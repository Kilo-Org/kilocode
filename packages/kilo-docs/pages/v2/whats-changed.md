---
title: "What Changed from Kilo v1"
description: "Day-1 guide to what stays compatible, what changed in configuration and behavior, and which features are removed or postponed in Kilo v2."
noindex: true
---

# What changed from Kilo v1

Kilo v2 keeps most v1 configuration and project definitions working out of the box, while introducing cleaner v2 config shapes, a shared local daemon, a new plugin API, and a revised server contract.

Use this page as a Day-1 checklist to avoid surprises when moving from v1 to v2.

## Works on Day 1 without changes

You do not need to rewrite your configuration before trying v2:

- **Existing `kilo.json(c)` files still load.** v2 normalizes supported v1 keys in memory without rewriting your files: `permission`, `tools`, `agent`, `mode`, `command`, `provider`, `mcp`, `skills.{paths,urls}`, `compaction.{preserve_recent_tokens,reserved,prune}`, `snapshot`, `autoupdate`, `attachment`, `reference`, `enabled_providers`, `disabled_providers`, and `plugin`. `small_model` is not converted; configure `agents.title.model` for session titles.
- **File-based definitions stay in place.** `.kilo/agents/` (plus legacy `agent/`, `mode/`, `modes/`), `.kilo/commands/` (and `command/`), `.kilo/skills/` (and `skill/`, `.claude/skills/`, `.agents/skills/`), `AGENTS.md`, and `CLAUDE.md` continue to be discovered.
- **Project rules and MCP definitions still load.** In the active local directory, `.kilo/rules/` and the supported `rules-<mode>/` folders provide instructions to all agents, even if a folder names just one mode. `.kilo/mcp.json` supplies MCP server defaults. See [config directories](/docs/v2/config#config-directories) for the supported paths and precedence.
- **Global config edits hot-reload.** Saving global `kilo.json(c)` reloads server settings and definitions. Project config changes are not hot-reloaded and require `/reload` or restarting the daemon or server. Terminal preferences saved through the settings API reload without restarting the TUI; editing `tui.json(c)` directly in an editor takes effect after restarting the TUI.
- **Kilo-specific config keys apply at runtime.** `web_search`, `subagent_model`, `subagent_variant`, `subagent_variant_overrides`, and `memory_model` are read and applied directly. Global `retention` settings also take effect; see [Kilo-specific settings](/docs/v2/config#kilo-specific-settings).
- **Project memory is opt-in.** Memory is disabled by default. Enable it per project with `/memory on` or **Settings → Context**, and configure `memory_model` in `kilo.json(c)`.
- **Todo tracking stays enabled by default.** Unlike upstream OpenCode v2 (which puts todos behind an experimental flag), Kilo v2 keeps `todowrite` enabled by default just like v1.

## Day-1 behavior and breaking changes

These changes affect existing v1 setups immediately on first run:

| Area | Kilo v1 | Kilo v2 | Action on Day 1 |
|---|---|---|---|
| External directory access | Prompted before accessing paths outside the project | `external_directory` defaults to `ask` on `code`, with built-in `allow` rules only for Kilo-managed directories | Existing behavior is preserved. Add an `allow` rule for a specific `external_directory` resource to grant access without prompting. |
| Workflows folder | `.kilo/workflows/*.md` | Existing project workflows remain available as slash commands. An explicit command with the same name wins. | Keep existing workflows in place. Use `.kilo/commands/` for new commands. `@file` references in command templates continue to be expanded. |
| Built-in agents | `code`, `architect`, `ask`, `debug`, `orchestrator` | Primary picker shows `code`, `ask`, `debug`, `plan`, and `orchestrator` (marked deprecated; `build` aliases `code`). `orchestrator` can still delegate via `task`. | Use `plan` instead of `architect`. Delegate parallel work with `subagent` directly from `code`, and prefer `plan` or `subagent` for new work instead of the deprecated `orchestrator`. |
| Permissions and tool names | `permission` object (`bash`, `task`, `write`, `patch`) | Ordered `permissions` array where the last match wins; `write` and `patch` are `edit`, while `bash` and `task` keep the same action names | Old `permission` still loads. When writing new rules, put broad `"*"` rules first and use `bash`, `task`, and `edit`. |
| Disabling an inherited MCP server | `{ "enabled": false }` without a `type` field | A v1 `mcp.<name>.enabled` override still works for a server supplied by the project's `.kilo/mcp.json`. | For a native v2 server, repeat its definition under `mcp.servers.<name>` and set `"disabled": true`. Remote OAuth fields use `snake_case` (`client_id`, `client_secret`, `callback_port`, `redirect_uri`). |
| Terminal settings (`tui.json`) | Layered global and project `tui.json(c)` files | Layered global and project `tui.json(c)` files, including `.kilo/` and `.kilocode/` directories | No change needed. Use `KILO_TUI_CONFIG` or `KILO_CONFIG_DIR` to add overrides. |
| Plugins | v1 plugin API | New plugin API; configured local plugin paths may name a single file or a directory (for example `./plugin/local` or `./plugin/local.ts`) | Port v1 plugins to the v2 plugin API. Renaming `plugin` to `plugins` is not enough. |
| Kilo Gateway sign-in | Legacy static API token | Managed account sign-in | If Kilo detects a stored legacy credential, choose **Reconnect to Kilo** and confirm the account if prompted. Signed-out users without organization restrictions still receive the anonymous Kilo Gateway catalog with free models such as `kilo-auto/free`; signing in is required for paid and account- or organization-restricted models. |
| Slash commands | `/share`, `/timestamps`, `/summarize` | `/share`, `/timestamps`, and `/summarize` remain registered in the TUI; `/summarize` aliases `/compact`. New Kilo slash commands include `/sandbox`, `/indexing`, `/usage`, `/remote`, `/privacy`, `/caffeinate`, and `/review`. | No change needed. `/compact` remains the primary compaction command. |
| Server API and auth | v1 HTTP/SDK API (`@kilocode/sdk`); `KILO_SERVER_PASSWORD` and `KILO_SERVER_USERNAME` supported, with the username defaulting to `kilo` | Breaking v2 server API (`@opencode-ai/sdk-next` and `@opencode-ai/client`); password is configured with `KILO_SERVER_PASSWORD`, and the username defaults to `kilo` and can be overridden with `KILO_SERVER_USERNAME` | Update custom scripts or integrations that call the local HTTP server API. |
| Background service | Per-client process | The interactive CLI attaches to a running local background daemon or otherwise uses an embedded server. The VS Code extension runs its own bundled server. | Use `kilo daemon status` or `kilo daemon restart` to manage the CLI daemon. Set `KILO_NO_DAEMON=1` to keep the interactive CLI on its embedded server. |
| `CLAUDE.md` discovery | Stopped at the first instruction filename found up the tree | Searches filename types in order (`AGENTS.md`, then `CLAUDE.md`, then `CONTEXT.md`) and stops at the first type with a match | An ancestor `AGENTS.md` still hides a nearer `CLAUDE.md`. Set `KILO_DISABLE_CLAUDE_CODE=1` or `KILO_DISABLE_CLAUDE_CODE_PROMPT=1` to skip all `CLAUDE.md` files. |

{% callout type="warning" title="Do not mix v1 and v2 keys inside the same nested entry" %}
Supported v1 and native v2 keys can coexist at the top level of `kilo.json(c)`. If both forms define the same setting, the legacy v1 value is retained and a compatibility diagnostic is emitted for the conflict. Inside an individual agent, provider, command, or model entry, keep the entry in one format. Agent Markdown frontmatter containing `permissions`, `request`, `system`, or `disabled` uses the v2 format. Unsupported legacy fields are ignored; a separate `variant` is still recognized alongside `model`.
{% /callout %}

## Postponed, unsupported, or removed features

### Postponed or not yet active in v2

- **JetBrains plugin:** Remains on v1 for now. See [JetBrains Extension](/docs/code-with-ai/platforms/jetbrains).

### Removed or intentionally unsupported

- **Inline autocomplete:** Removed.
- **LSP execution and diagnostics:** v2 accepts and preserves the `lsp` config key without error, but it does not launch language servers, expose LSP tools, or collect LSP diagnostics. Use your project's lint, typecheck, or compiler commands instead.
- **Ignored v1 config fields:** Some are reported only in debug logs. A quiet startup does not mean they took effect.
  - `logLevel` (set `KILO_LOG_LEVEL` instead)
  - `server` (configure the server with `kilo serve` flags or the daemon network options instead)
  - `layout`
  - Top-level `subagent_depth` (use `experimental.subagent_depth`)
  - `compaction.tail_turns` (not converted or retained; `compaction.prune` is retained, and use `compaction.keep.tokens` and `compaction.buffer` for the migrated token settings)
  - Provider `id`, `whitelist`, and `blacklist` (use `providers.<id>.models.<model>.disabled: true` or `policies`)
  - Model `release_date`, `attachment`, `reasoning`, `temperature`, `experimental`, non-`deprecated` `status`, and boolean `interleaved`
  - Agent `name` inside JSON config
  - Experimental keys `batch_tool`, `openTelemetry`, `primary_tools`, `continue_loop_on_deny`, and `disable_paste_summary`
  - Retired Kilo v1 keys `console`, `experimental.semantic_indexing` (use `indexing.enabled`), `experimental.codebase_search`, and `experimental.shared_agent_board` (use top-level `shared_agent_board`)
- **Removed or accepted without warning:**
  - `experimental.sandbox`, `experimental.sandbox_restrict_network`, and `experimental.sandbox_writable_paths`. Use the top-level `sandbox` setting instead.
  - Agent `temperature`, `top_p`, and `options` in `request.body` (kept in the schema without being sent to the model; set sampling options on a model variant under `providers.<id>.models.<model>.variants` instead)

## Next steps

- See [Configuration](/docs/v2/config) for native v2 config syntax and v1-to-v2 key equivalents.
- See [Enterprise](/docs/v2/enterprise) for managed machine configuration, `policies`, and hardening templates.
