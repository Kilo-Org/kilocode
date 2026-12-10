---
title: "What Changed from Kilo v1"
description: "Day-1 guide to what stays compatible, what changed in configuration and behavior, and which features are removed or postponed in Kilo v2."
noindex: true
---

# What changed from Kilo v1

Kilo v2 keeps most v1 configuration and project definitions working out of the box, while introducing cleaner v2 config shapes, a shared background service, a new plugin API, and a revised server contract.

Use this page as a Day-1 checklist to avoid surprises when moving from v1 to v2.

## Works on Day 1 without changes

You do not need to rewrite your configuration before trying v2:

- **Existing `kilo.json(c)` files still load.** v2 normalizes supported v1 keys in memory without rewriting your files: `permission`, `tools`, `agent`, `mode`, `command`, `provider`, `mcp`, `skills.{paths,urls}`, `compaction.{preserve_recent_tokens,reserved}`, `small_model`, `snapshot`, `autoupdate`, `attachment`, `reference`, `enabled_providers`, `disabled_providers`, and `plugin`.
- **File-based definitions stay in place.** `.kilo/agents/` (plus legacy `agent/`, `mode/`, `modes/`), `.kilo/commands/` (and `command/`), `.kilo/skills/` (and `skill/`, `.claude/skills/`, `.agents/skills/`), `AGENTS.md`, and `CLAUDE.md` continue to be discovered.
- **Config edits hot-reload.** Saving `kilo.json(c)` or `cli.json` reloads agents, commands, skills, MCP servers, and plugins automatically without restarting Kilo.
- **Todo tracking stays enabled by default.** Unlike upstream OpenCode v2 (which puts todos behind an experimental flag), Kilo v2 keeps `todowrite` enabled by default just like v1.

## Day-1 behavior and breaking changes

These changes affect existing v1 setups immediately on first run:

| Area | Kilo v1 | Kilo v2 | Action on Day 1 |
|---|---|---|---|
| External directory access | Prompted before accessing paths outside the project | `external_directory` is `allow` by default on `code` | Add `{ "action": "external_directory", "resource": "*", "effect": "ask" }` to `permissions` if you want v1's prompt back. |
| Workflows folder | `.kilo/workflows/*.md` | Removed and unified into Commands | Move workflow files to `.kilo/commands/`. Note that `@file` references in command templates are no longer auto-expanded. |
| Built-in agents | `code`, `architect`, `ask`, `debug`, `orchestrator` | Primary picker shows `code`, `ask`, `debug`, `plan` (`build` aliases `code`; `orchestrator` is hidden from the picker and kept read-only for imported sessions) | Use `plan` instead of `architect`. Delegate parallel work with `subagent` directly from `code`. |
| Permissions and tool names | `permission` object (`bash`, `task`, `write`, `patch`) | Ordered `permissions` array where the last match wins; `bash` is `shell`, `task` is `subagent`, `write` and `patch` are `edit` | Old `permission` still loads. When writing new rules, put broad `"*"` rules first and use `shell`, `subagent`, and `edit`. |
| Disabling an inherited MCP server | `{ "enabled": false }` without a `type` field | Ignored with a warning | Re-declare the server under `mcp.servers.<name>` with `"disabled": true` and its `type`. Remote OAuth fields now use `snake_case` (`client_id`, `client_secret`, `callback_port`, `redirect_uri`). |
| Terminal settings (`tui.json`) | Layered global and project `tui.json(c)` files | Single global `~/.config/kilo/cli.json` file | Global `tui.json` auto-migrates once on first launch. Project-local `tui.json` is not migrated, and edits to `tui.json` are ignored after `cli.json` exists. |
| Plugins | v1 plugin API and single-file local paths | Breaking v2 plugin API; configured local plugin paths must be directories (for example `./plugin/local/index.ts`) | v1 plugins do not run in v2 even after renaming `plugin` to `plugins`. Port plugins to the v2 plugin API. |
| Kilo Gateway sign-in | Legacy static API token | Managed account sign-in | Existing legacy logins show **Reconnect to Kilo**; confirm the displayed account once. Kilo Gateway models are not listed while signed out. |
| Slash commands | `/share`, `/timestamps`, `/summarize` | Removed | Use `/compact` instead of `/summarize`. New Kilo slash commands include `/periodic`, `/sandbox`, `/indexing`, `/usage`, `/marketplace`, `/remote`, `/privacy`, `/caffeinate`, and `/review`. |
| Server API and auth | v1 HTTP/SDK API; `KILO_SERVER_USERNAME` supported | Breaking v2 server API (`@opencode/client`); username is fixed and only password is configurable (`KILO_SERVER_PASSWORD` or `OPENCODE_PASSWORD`) | Update custom scripts or integrations that call the local HTTP server API. |
| Background service | Per-client process | Shared background daemon (`kilo service status`, `kilo service restart`) | Use `kilo --standalone` to run the TUI with an isolated private server. |
| `CLAUDE.md` discovery | Stopped at the first instruction filename found up the tree | Picks per directory (`AGENTS.md` preferred, `CLAUDE.md` fallback) | A root `AGENTS.md` no longer hides a nested `CLAUDE.md`. Set `KILO_DISABLE_CLAUDE_CODE=1` or `KILO_DISABLE_CLAUDE_CODE_PROMPT=1` to skip all `CLAUDE.md` files. |

{% callout type="warning" title="Do not mix v1 and v2 keys inside the same nested entry" %}
Supported v1 and native v2 keys can coexist at the top level of `kilo.json(c)` (native v2 wins on conflict). Inside an individual agent, provider, command, or model entry, keep the entry in one format. The same applies to agent Markdown frontmatter: a file containing any of `permissions`, `request`, `system`, or `disabled` is parsed strictly as v2, and v1 fields in that file are ignored with a warning.
{% /callout %}

## What `kilo import v1` does not migrate

Running `kilo import v1 --config` (or **Import Sessions and Config from Kilo v1** in VS Code) imports v1 sessions and global config (`kilo.json(c)`, global skills, agents, commands, modes, rules, and `AGENTS.md`) without overwriting existing v2 files.

It intentionally skips:

- Project-level `.kilo/` configuration
- v1 plugins
- Saved provider credentials (sign in again via `/connect` or `kilo account login`)
- Terminal preferences (`tui.json`)
- `.kilo/workflows/` files (move them to `.kilo/commands/`)

## Postponed, unsupported, or removed features

### Postponed or not yet active in v2

- **Memory:** Postponed for the initial v2 release.
- **JetBrains plugin:** Remains on v1 for now. See [JetBrains Extension](/docs/code-with-ai/platforms/jetbrains).
- **Config keys accepted without effect yet:** `retention`, `web_search`, `subagent_model`, `subagent_variant`, `subagent_variant_overrides`, and `memory_model` are accepted by the schema so existing configs stay valid, but they do not take effect yet in this release.

### Removed or intentionally unsupported

- **Inline autocomplete:** Removed.
- **LSP execution and diagnostics:** v2 accepts and preserves the `lsp` config key without error, but it does not launch language servers, expose LSP tools, or collect LSP diagnostics. Use your project's lint, typecheck, or compiler commands instead.
- **Ignored v1 config fields (emit warnings on load):**
  - `logLevel` (set `OPENCODE_LOG_LEVEL` instead)
  - `server` (use `kilo service` and explicit server options)
  - `layout`
  - Top-level `subagent_depth` (use `experimental.subagent_depth`)
  - `compaction.prune` and `compaction.tail_turns` (use `compaction.keep.tokens` and `compaction.buffer`)
  - Provider `id`, `whitelist`, and `blacklist` (use `providers.<id>.models.<model>.disabled: true` or `policies`)
  - Model `release_date`, `attachment`, `reasoning`, `temperature`, `experimental`, non-`deprecated` `status`, and boolean `interleaved`
  - Agent `temperature`, `top_p`, and `options` in `request.body` (set sampling options on a model variant under `providers.<id>.models.<model>.variants`)
  - Experimental keys `batch_tool`, `openTelemetry`, `primary_tools`, `continue_loop_on_deny`, and `disable_paste_summary`
  - `experimental.background_compaction` (background compaction is on by default; set `compaction.background: false` to disable)

## Next steps

- See [Configuration](/docs/v2/config) for native v2 config syntax and v1-to-v2 key equivalents.
- See [Enterprise](/docs/v2/enterprise) for managed machine configuration, `policies`, and hardening templates.
