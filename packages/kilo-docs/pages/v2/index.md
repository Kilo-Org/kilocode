---
title: "Kilo v2 Overview"
description: "Get started with Kilo v2 and see what changed in configuration, CLI, and enterprise controls."
noindex: true
---

# Kilo v2

Kilo v2 runs on the OpenCode v2 runtime with Kilo's native agents, Kilo Gateway, OS sandboxing, codebase indexing, Agent Manager, Marketplace, and scheduled wakeups built on top.

{% callout type="info" title="Coming from Kilo v1?" %}
The v2 release reads `kilo.json(c)` and supported project `.kilo/` files in place. See [What changed from v1](/docs/v2/whats-changed) for workflow compatibility, terminal settings, permission changes, and Day-1 behavior updates.
{% /callout %}

## What is in this section

| Page | Covers |
|---|---|
| [What Changed from v1](/docs/v2/whats-changed) | What works unchanged, Day-1 breaking and behavioral changes, and removed or postponed features. |
| [Configuration](/docs/v2/config) | Native v2 `kilo.json(c)` and `tui.json(c)` structure, precedence, v1 key mapping, Kilo settings, and environment variables. |
| [Enterprise](/docs/v2/enterprise) | Managed machine configuration, the binary `policies` firewall, hardening templates, sandboxing, and Kilo Cloud Enterprise controls. |

## Install and launch

The examples below use the v2 release name `kilo`. The npm preview (`@kilocode/cli@kilo-v2`) and the **Kilo Code (v2 preview)** extension are separate from the default releases. A preview may use a different executable and session database.

{% tabs %}
{% tab label="CLI" %}

To try the npm preview, check which executable it publishes, then install the tagged package. Use a separate npm prefix if you want to keep a global v1 installation.

```bash
npm view @kilocode/cli@kilo-v2 bin
npm install -g @kilocode/cli@kilo-v2
```

With the v2 release build installed, start the interactive terminal UI in your project directory:

```bash
kilo
```

Or run a single prompt non-interactively:

```bash
kilo run "Summarize the test failures in this repository"
```

The interactive CLI attaches to a running local daemon or otherwise uses an embedded server. Use `kilo daemon status` to inspect the daemon and `kilo daemon start` to start it. The VS Code extension runs its own bundled server.

{% /tab %}
{% tab label="VS Code" %}

1. For the preview, install **Kilo Code (v2 preview)** from the pre-release channel with `code --install-extension kilocode.kilo-code --pre-release` and open your project.
2. Open the Kilo sidebar and sign in with Kilo Gateway or connect another model provider.

{% /tab %}
{% /tabs %}

## Sign in and connect providers

Kilo Gateway is the built-in `kilo` provider.

1. Run `kilo account login` (or open `/connect` in the TUI and select **Kilo Gateway**).
2. Complete sign-in in your browser.
3. If Kilo detects a stored legacy credential, choose **Reconnect to Kilo** and confirm the account if prompted.

Signed-out users without organization restrictions receive the anonymous Kilo Gateway catalog, which includes free models such as `kilo-auto/free`. Signing in is required for paid models and account-restricted access, and organizations that restrict access still require sign-in. Use `kilo account status`, `kilo account profile` (which reports your balance), `kilo account select-organization`, `kilo account personal`, or `kilo account logout` to manage your account, and `kilo models` to list available models.

To connect Anthropic, OpenAI, Bedrock, Vertex, or custom OpenAI-compatible gateways directly, run `/connect` in the TUI or configure them under `providers` in [Configuration](/docs/v2/config).

## Kilo features built on top of OpenCode v2

Kilo v2 extends the OpenCode v2 runtime with Kilo-owned capabilities:

- **OS sandboxing:** When enabled on macOS or Linux, the sandbox limits where tools can write and denies outbound network access from sandboxed tools by default. See [Sandboxing](/docs/getting-started/settings/sandboxing).
- **Codebase Indexing and Semantic Search:** Local or Qdrant-backed vector indexing powering `semantic_search` (`/indexing`). See [Codebase Indexing](/docs/customize/context/codebase-indexing) and [Semantic Search](/docs/automate/tools/semantic-search).
- **Agent Manager and Worktrees:** Parallel sessions in isolated git worktrees with `.kilo/setup-script` and `.kilo/run-script` automation. See [Agent Manager](/docs/automate/agent-manager) and [Agent Manager Workflows](/docs/automate/agent-manager-workflows).
- **Scheduled Wakeups:** Per-session scheduling with `schedule_wakeup`, `cancel_wakeup`, and `cron_*` tools.
- **Marketplace:** Browse and install skills, agents, and MCP servers into global or project config from the Kilo Marketplace in the VS Code extension. See [Marketplace](/docs/customize/marketplace).
- **Shared Agent Board, Remote Control, and Session Sync:** Multi-agent coordination across background subagents, remote control via Kilo Cloud (`/remote`), automatic session sync for signed-in organization accounts, privacy mode (`/privacy`), and keep-awake (`/caffeinate`).

## Unchanged Kilo platform documentation

These platform surfaces work the same way with Kilo v2 and remain documented in their existing sections:

- [Kilo Gateway](/docs/gateway)
- [Kilo for Teams](/docs/collaborate/teams/getting-started) and [Enterprise SSO](/docs/collaborate/enterprise/sso)
- [Cloud Agent](/docs/code-with-ai/platforms/cloud-agent) and [Code Reviews](/docs/automate/code-reviews/overview)
