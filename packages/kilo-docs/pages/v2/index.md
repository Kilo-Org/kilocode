---
title: "Kilo v2 Overview"
description: "Get started with Kilo v2, onboard from Kilo v1, and find what changed in configuration, CLI, and enterprise controls."
noindex: true
---

# Kilo v2

Kilo v2 runs on the OpenCode v2 runtime with Kilo's native agents, Kilo Gateway, OS sandboxing, codebase indexing, Agent Manager, Marketplace, and scheduled Flows built on top.

{% callout type="info" title="Coming from Kilo v1?" %}
Most existing `kilo.json(c)` settings, skills, agents, and `AGENTS.md` files work in v2 without rewriting them. Before your first session, review [What Changed from v1](/docs/v2/whats-changed) for Day-1 behavioral changes (such as `external_directory` defaults, `.kilo/workflows/` moving to `.kilo/commands/`, `cli.json`, and v1 plugins).
{% /callout %}

## What is in this section

| Page | Covers |
|---|---|
| [What Changed from v1](/docs/v2/whats-changed) | What works unchanged, Day-1 breaking and behavioral changes, and removed or postponed features. |
| [Configuration](/docs/v2/config) | Native v2 `kilo.json(c)` and `cli.json` structure, precedence, v1 key mapping, Kilo settings, and environment variables. |
| [Enterprise](/docs/v2/enterprise) | Managed machine configuration, the binary `policies` firewall, hardening templates, sandboxing, and Kilo Cloud Enterprise controls. |

## Install and launch

{% tabs %}
{% tab label="CLI" %}

Install the Kilo CLI globally with your package manager:

```bash
npm install -g @kilocode/cli
```

Start the interactive terminal UI in your project directory:

```bash
kilo
```

Or run a single prompt non-interactively:

```bash
kilo run "Summarize the test failures in this repository"
```

Kilo v2 uses a shared background service (`kilo service`) that starts automatically when you launch the CLI or VS Code extension. Config edits reload automatically without restarting the service.

{% /tab %}
{% tab label="VS Code" %}

1. Open VS Code and open the Extensions view (`Ctrl+Shift+X` / `Cmd+Shift+X`).
2. Search for **Kilo Code** and install or update the extension.
3. Open the Kilo sidebar and sign in with Kilo Gateway or connect another model provider.

If you already have a Kilo v1 store on the same machine, VS Code offers to import your recent v1 sessions, Agent Manager sessions, and global config on first startup. You can also run **Import Sessions and Config from Kilo v1** anytime from the sidebar `...` menu.

{% /tab %}
{% /tabs %}

## Sign in and connect providers

Kilo Gateway is the built-in `kilo` provider.

1. Run `kilo account login` (or open `/connect` in the TUI and select **Kilo Gateway**).
2. Complete sign-in in your browser.
3. If you previously signed in with a legacy static API token, Kilo shows **Reconnect to Kilo**. Confirm the displayed account once to move to a managed account session.

Kilo Gateway models appear once you are signed in. Use `kilo account status`, `kilo account profile`, `kilo account balance`, or `kilo account logout` to manage your account, and `kilo models` to list available models.

To connect Anthropic, OpenAI, Bedrock, Vertex, or custom OpenAI-compatible gateways directly, run `/connect` in the TUI or configure them under `providers` in [Configuration](/docs/v2/config).

## Import from Kilo v1

If you are upgrading from Kilo v1, import your existing sessions and global configuration without modifying your v1 files:

```bash
kilo import v1 --since 14d --config
```

- **What gets copied:** v1 sessions (incremental and safe to re-run), global `kilo.json(c)`, global skills, agents, commands, modes, rules, and `AGENTS.md`. Existing v2 files are not overwritten.
- **What is not copied:** project-level `.kilo/` overrides, v1 plugins (new plugin API in v2), saved provider credentials, `tui.json` preferences, and `.kilo/workflows/` files (move these to `.kilo/commands/`).

Keep a backup copy of your v1 config if you still switch back to v1 tools (such as the [JetBrains plugin](/docs/code-with-ai/platforms/jetbrains), which remains on v1 for now). Do not point v1 at config files after converting them to native v2-only keys.

## Kilo features built on top of OpenCode v2

Kilo v2 extends the OpenCode v2 runtime with Kilo-owned capabilities:

- **OS Sandboxing:** Filesystem write confinement and default-deny outbound network proxy on macOS and Linux. See [Sandboxing](/docs/getting-started/settings/sandboxing).
- **Codebase Indexing and Semantic Search:** Local or Qdrant-backed vector indexing powering `semantic_search` (`/indexing`). See [Codebase Indexing](/docs/customize/context/codebase-indexing) and [Semantic Search](/docs/automate/tools/semantic-search).
- **Agent Manager and Worktrees:** Parallel sessions in isolated git worktrees with `.kilo/setup-script` and `.kilo/run-script` automation. See [Agent Manager](/docs/automate/agent-manager) and [Agent Manager Workflows](/docs/automate/agent-manager-workflows).
- **Scheduled Flows and Wakeups:** Always-on local scheduling with `/periodic` Flows (fresh sessions on `every`, `cron`, `at`, or `in` triggers with explicit allowlists) plus per-session `schedule_wakeup` and `cron_*` tools.
- **Marketplace:** Browse and install skills, agents, and MCP servers into global or project config via VS Code or `/marketplace`. See [Marketplace](/docs/customize/marketplace).
- **Shared Agent Board, Remote Control, and Session Sync:** Multi-agent coordination across background subagents, remote control via Kilo Cloud (`/remote`), signed-in session sync (`kilo sync`), privacy mode (`/privacy`), and keep-awake (`/caffeinate`).

## Unchanged Kilo platform documentation

These platform surfaces work the same way with Kilo v2 and remain documented in their existing sections:

- [Kilo Gateway](/docs/gateway)
- [Kilo for Teams](/docs/collaborate/teams/getting-started) and [Enterprise SSO](/docs/collaborate/enterprise/sso)
- [Cloud Agent](/docs/code-with-ai/platforms/cloud-agent) and [Code Reviews](/docs/automate/code-reviews/overview)
- [Kilo Desktop](/docs/desktop/overview)
