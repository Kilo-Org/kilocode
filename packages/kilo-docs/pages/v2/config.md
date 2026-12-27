---
title: "Kilo v2 Configuration"
description: "Configure Kilo v2 with kilo.json(c) and tui.json(c): file locations, precedence, v1-to-v2 key mapping, Kilo settings, and environment variables."
noindex: true
---

# Configuration

Kilo v2 splits configuration into two surfaces:

- **`kilo.json` / `kilo.jsonc`** (server and workspace config): models, agents, commands, skills, permissions, policy rules (`experimental.policies`), MCP servers, plugins, providers, and Kilo features (`sandbox`, `indexing`, `retention`, and more).
- **`tui.json` / `tui.jsonc`** (terminal client config): themes, keybinds, leader timeout, notifications, diffs, cursor, prompt, and other terminal UI settings. Kilo layers global and project files, and `KILO_TUI_CONFIG` and `KILO_CONFIG_DIR` add overrides.

{% callout type="info" title="Coming from Kilo v1?" %}
Existing supported v1 keys in `kilo.json(c)` continue to load automatically without modifying your files. You can update to native v2 syntax gradually.
{% /callout %}

## File locations and precedence

Kilo reads JSON or JSONC (JSONC supports comments and trailing commas). For ordinary settings, `kilo.jsonc` wins over `kilo.json` in the global and project directory roots and in `.kilo/` and `.kilocode/` directories. In the managed system directory, Kilo loads `kilo.jsonc`, `kilo.json`, `opencode.jsonc`, and `opencode.json` in that order, so `kilo.json` overrides `kilo.jsonc`.

For ordinary settings, later sources override earlier ones. The local sources are listed from lowest to highest precedence:

| Precedence | Scope | Path |
|---|---|---|
| 1 (lowest) | Global directory | `~/.config/kilo/kilo.json(c)` (or `$XDG_CONFIG_HOME/kilo/`), or the directory set in `KILO_CONFIG_DIR` when that variable is set |
| 2 | Explicit config file | Path set in `KILO_CONFIG` |
| 3 | Project directories | Current directory and each ancestor up to the git worktree root (or filesystem root outside git). All direct `kilo.json(c)` files load farthest-to-nearest first, then all `.kilo/kilo.json(c)` files farthest-to-nearest (so `.kilo/` overrides direct files, and nearer files win within each pass). |
| 4 | Inline JSON | `KILO_CONFIG_CONTENT` |
| 5 | Managed system config | `/etc/kilo/kilo.json(c)` (Linux), `/Library/Application Support/kilo/kilo.json(c)` (macOS), `%ProgramData%\kilo\kilo.json(c)` (Windows) |
| 6 (highest) | macOS MDM preferences | `/Library/Managed Preferences/[<user>/]ai.opencode.managed.plist` |

Within each project pass, a linked git worktree also reads the corresponding directories in the primary checkout as lower-priority defaults.

Connected integrations can supply settings below the global directory. For `experimental.policies`, Kilo currently loads rules from global and project v2 config sources only, with global policy overriding project policy so a project cannot relax a global denial. Managed system config, MDM preferences, environment-based config outside the global directory (`KILO_CONFIG`, `KILO_CONFIG_CONTENT`), and remote config are not currently evaluated as policy sources. `KILO_CONFIG_DIR` replaces the global config directory for all configuration sources, including policies and file-based definitions, so policies in `$KILO_CONFIG_DIR/kilo.json(c)` are evaluated as the global (highest-authority) policy source while `~/.config/kilo/kilo.json(c)` is not read. See [policy evaluation order](/docs/v2/enterprise#policy-evaluation-order).

Strings in `kilo.json(c)` support `{env:NAME}` and `{file:path}` substitution. Trusted config sources, such as global user config and explicitly set paths, resolve both. Project config is untrusted: it rejects `{env:NAME}`, allows `{file:path}` reads only inside the project root, and skips a config file with a rejected reference. Kilo automatically reloads changes saved to the global `kilo.json(c)`. Project config is read when the project opens, so save project config changes and reopen the project to apply them.

## Config directories

Kilo scans the global directory (`KILO_CONFIG_DIR` when set, otherwise `~/.config/kilo/` or `$XDG_CONFIG_HOME/kilo/`) and each discovered project `.kilo/` directory for file-based definitions:

| Content | Path pattern |
|---|---|
| Commands | `{command,commands}/**/*.md` (relative path without `.md` becomes `/name`) |
| Agents | `{agent,agents}/**/*.md` (`{mode,modes}/*.md` always load as primary agents) |
| Skills | `{skill,skills}/<id>/SKILL.md` (nested up to 6 levels) or flat `{skill,skills}/*.md`; also `.claude/skills/` and `.agents/skills/` |
| Plugins | `{plugin,plugins}/*.{ts,js}` or a plugin package directory |

Instruction files use a separate search: Kilo reads the global `AGENTS.md` (or `~/.claude/CLAUDE.md` if absent). In the current directory and its ancestors, Kilo searches filename types in order (`AGENTS.md`, then `CLAUDE.md` unless disabled, then `CONTEXT.md`) and stops at the first filename type with any match. An ancestor `AGENTS.md` therefore hides a nearer `CLAUDE.md`. Use `instructions` to add paths, globs, or URLs.

With project config enabled, Kilo also reads these v1 files directly from `.kilo/` in the active local directory:

- `workflows/<name>.md` supplies the `/<name>` command unless an explicit command overrides it. Use `commands/<name>.md` for new commands.
- `rules/*.md` and `rules-{code,architect,ask,debug,orchestrator}/*.md` supply **shared instructions**. A file in `rules-ask/`, for example, is visible to other agents too. Rules and workflows read direct `.md` files, not nested folders.
- `mcp.json` supplies server defaults from its `mcpServers` object, including local `command` and `args`, or a remote `sse` or `streamable-http` server with a `url`. Native `mcp.servers` entries take precedence. Header values in this file are literal. `alwaysAllow` is ignored; configure tool access under `permissions` instead.

Rules and workflows can include project files with `{file:relative-path}`. An out-of-scope include or an `{env:NAME}` reference causes Kilo to skip that Markdown file.

## Native v2 `kilo.jsonc` example

```jsonc
{
  "model": "kilo/anthropic/claude-sonnet-4.5",
  "default_agent": "code",
  "permissions": [
    { "action": "bash", "resource": "*", "effect": "ask" },
    { "action": "bash", "resource": "git status *", "effect": "allow" },
    { "action": "bash", "resource": "rm -rf *", "effect": "deny" },
    { "action": "read", "resource": "secrets/*", "effect": "ask" }
  ],
  "experimental": {
    "policies": [
      { "action": "provider.use", "resource": "openai", "effect": "deny" }
    ]
  },
  "agents": {
    "reviewer": {
      "description": "Reviews changes without editing files",
      "mode": "subagent",
      "permissions": [
        { "action": "edit", "resource": "*", "effect": "deny" }
      ]
    },
    "title": {
      "model": "kilo/deepseek/deepseek-v3.2"
    }
  },
  "commands": {
    "test": {
      "template": "Run the tests in $ARGUMENTS"
    }
  },
  "skills": ["./team-skills", "https://example.com/skills/"],
  "instructions": ["docs/architecture.md"],
  "mcp": {
    "servers": {
      "playwright": {
        "type": "local",
        "command": ["npx", "@playwright/mcp"],
        "disabled": false,
        "timeout": {
          "startup": 30000,
          "request": 30000
        }
      }
    }
  },
  "plugins": [
    "@acme/kilo-plugin",
    { "package": "./plugins/local", "options": {} }
  ]
}
```

## v1 to v2 key mapping

| v1 key | Native v2 key | Notes |
|---|---|---|
| `permission` and `tools` | `permissions` | Ordered array of `{ action, resource, effect }` where the last match wins. Put broad `"*"` rules first. Only `write` and `patch` are renamed to `edit`; `bash` and `task` keep their action names. |
| `agent` and `mode` | `agents` | `prompt` -> `system`, `disable` -> `disabled`, `maxSteps` -> `steps`. `model` (as `provider/model`) and `variant` remain separate fields on the v2 agent. |
| `small_model` | Not converted | `small_model` is not migrated. To set the model used for session titles, configure `agents.title.model`. |
| `command` | `commands` | Entries are copied unchanged, including `subtask`. A model-only entry can change an existing command without repeating its template. |
| `provider` | `providers` | When `npm` is set, `api` becomes `{ type: "aisdk", package, url, settings }`: `package` keeps the `npm` value unchanged (no `aisdk:` prefix). `url` comes from the top-level `api` field, or otherwise from `options.baseURL` for packages with a dedicated lowerer, so a custom `options.baseURL` migrates without manual changes. For those packages, lowered `options` populate `settings`, and option headers and body move under `request` (`request.headers`, `request.body`). For packages without a dedicated lowerer, the fallback does not extract `options.baseURL` into `url` (so `url` is set only when the top-level `api` field is present), leaves `settings` empty, moves `options.headers` to `request.headers` (an `authToken` becomes an `Authorization` header), and places the remaining options in `request.body`. |
| `mcp.<name>` | `mcp.servers.<name>` | `enabled: false` -> `disabled: true`; OAuth keys use `snake_case`. A numeric server `timeout` maps to `request` in milliseconds; use an object to set `startup` and `request` separately. |
| `skills.{paths,urls}` | `skills` | Single ordered array of paths and URLs. |
| `compaction.preserve_recent_tokens` | `compaction.keep.tokens` | `compaction.prune` is retained. `compaction.reserved` maps to an integer `compaction.buffer`. `tail_turns` and `threshold_percent` are not converted or retained. |
| `plugin` | `plugins` | Package-and-options tuple becomes `{ package, options }`. Local paths may name a single file or a directory. |
| `enabled_providers` / `disabled_providers` | `experimental.policies` | Expressed as `provider.use` allow/deny statements. |
| `snapshot` | `snapshots` | Boolean value unchanged. |
| `autoupdate` | `autoupdate` | Keeps its boolean or `"notify"` value unchanged. |
| `attachment` | `attachments` | Nested `image` fields keep the same names. |
| `reference` | `references` | Entry shapes unchanged. |

## Permissions quick rules

`permissions` is an ordered array of `{ action, resource, effect }` (`allow`, `ask`, or `deny`):

- The **last matching rule wins**, so put broad rules before specific overrides.
- Unmatched actions prompt (`ask`).
- A `deny` on `resource: "*"` hides that tool from the model.
- Top-level `permissions` apply to every agent. A broad top-level `allow` cannot widen `ask` or `plan`; use that agent's own `permissions` for an explicit exception. You can restrict `explore`'s shell rules but cannot widen them.
- `external_directory` defaults to `ask` on `code` in v2. Built-in `allow` rules apply only to Kilo-managed directories, such as the config, temporary, skill, and reference directories. Add an `allow` rule for a specific `external_directory` resource if you want to grant access without prompting.
- MCP tools match `<server>_<tool>` (for example `github_*`).
- With local project config enabled, `.kilocodeignore` can deny `read` and `edit` (including writes and patches) even when a permission rule allows them. It does not filter shell commands or search results.

## Kilo-specific settings

Kilo adds these top-level keys to `kilo.json(c)`:

| Key | Effect |
|---|---|
| `indexing` | Configures codebase indexing and `semantic_search` (`enabled`, `provider`, `model`, `vectorStore`: `lancedb` or `qdrant`, search tuning). See [Codebase Indexing](/docs/customize/context/codebase-indexing). |
| `sandbox` | `{ enabled, network: "allow"\|"deny", writable_paths, allowed_hosts }`. Only global config can set `writable_paths` and `allowed_hosts`; `KILO_CONFIG_CONTENT` is treated as local config and strips those fields. Project and inline configs can only enable the sandbox or tighten `network` to `"deny"`. See [Sandboxing](/docs/getting-started/settings/sandboxing). |
| `retention` | Opt-in cleanup of old local sessions. Set `retention.enabled` to `true` in the global config; `retention.maxAgeDays` defaults to `30`. A recent or active session protects its session tree. |
| `remote_control` | Allows Kilo Cloud to drive local sessions (also `/remote` or `kilo remote`). |
| `privacy_mode` | Blurs account email, balance, and team in the TUI. Any `true` in any config enables it. |
| `hide_prompt_training_models` | Hides Gateway models that may train on prompts and denies provider data collection. |
| `shared_agent_board` | Default on. Exposes `board_read` and `board_post` when a session and its subagents are actively coordinating. |
| `web_search` | Boolean, default `false`. Makes the `websearch` tool available to models from all providers; models on the Kilo provider have it available without this key. See [Web search availability](/docs/automate/tools#web-search-availability). |
| `subagent_model` | Default model (`provider/model`) for subagents launched by the `task` tool. If unset or unavailable, subagents inherit the calling agent's model. See [Models during delegation](/docs/code-with-ai/agents/model-selection#models-during-delegation). |
| `subagent_variant` | Default model variant for `task`-tool subagents when `subagent_model` is configured. Applies only when the selected model defines that variant. |
| `subagent_variant_overrides` | Map of `provider/model` to variant name for `task`-tool subagents. A valid override takes precedence over saved, agent-specific, inherited, and `subagent_variant` defaults for that model. |
| `memory_model` | Model (`provider/model`) for automatic project memory saves. If unset, malformed, or unavailable, auto-save uses the session model; explicit saves and recall are unaffected. See [Use a different model for auto-save](/docs/customize/context/memory#use-a-different-model-for-auto-save). |
| `commit_message` | `{ "prompt": "..." }` overrides the commit-message generation prompt. |
| `reasoning_display` | `expanded`, `preview`, or `headline` (`auto_collapse_reasoning` is deprecated). |
| `terminal_command_display`, `code_edit_display`, `mcp_tool_display` | `expanded` or `collapsed` for VS Code chat tool cards. |

Saved auto-approve (`/auto-approve`) is not a config key. Toggling it persists a global allow-all permission rule (`permission` `"*"` -> `"*"` -> `allow`) shared across clients. Project rules can narrow that rule, and explicit `deny` rules and interactive prompts still apply. A managed policy can prevent enabling saved auto-approve. In the VS Code extension, the separate `Ctrl+Alt+A` (`Cmd+Alt+A` on macOS) shortcut toggles the VS Code-only setting `kilo-code.new.autoApprove.enabled`; while enabled, VS Code automatically replies `"once"` to eligible permission requests at runtime without modifying the shared global CLI config.

## Terminal client settings (`tui.json`)

Kilo layers terminal settings from `tui.json` and `tui.jsonc` files. Later sources override earlier ones:

1. Global config directory: `~/.config/kilo/tui.json(c)` (or `$XDG_CONFIG_HOME/kilo/`).
2. Explicit override: the file path set in `KILO_TUI_CONFIG`.
3. Project files: `tui.json(c)` files in the current directory and each ancestor up to the filesystem root, loaded farthest-to-nearest so the closest file wins.
4. Config directories: `tui.json(c)` files in each discovered `.kilo/` and `.kilocode/` directory (walking ancestors up to the filesystem root), plus `KILO_CONFIG_DIR` when set.

Within a directory, `tui.jsonc` wins over `tui.json`. Common keys include `theme` (theme name string), `keybinds` (`keybinds.leader` defaults to `ctrl+x`), `leader_timeout` (default `2000` ms), `attention` (notifications and sounds, off by default), `diff_style` (`auto` or `stacked`), `cursor`, `mouse`, `prompt`, `scroll_speed`, `scroll_acceleration`, `plugin`, `plugin_enabled`, `title_icon`, and `vim`.

Edit `tui.json(c)` directly for custom settings such as `keybinds`; direct edits take effect after restarting the TUI. Terminal settings saved through the settings API (`tui.config.update`) emit `global.config.updated`, so running TUIs reload the updated configuration without restarting.

## Environment variables

| Variable | Effect |
|---|---|
| `KILO_CONFIG` | Path to an additional config file. |
| `KILO_CONFIG_DIR` | Sets the global `kilo.json(c)` directory, replacing `~/.config/kilo/` (or `$XDG_CONFIG_HOME/kilo/`). The directory is read for all configuration sources, including `experimental.policies` and file-based definitions, even when project config is disabled. |
| `KILO_TUI_CONFIG` | Path to an additional `tui.json(c)` file loaded after the global terminal config. |
| `KILO_DB` | Selects a SQLite session database. Accepts `:memory:` and resolves relative paths under the data directory. |
| `KILO_CONFIG_CONTENT` | Inline JSON config applied after project config, before managed settings. |
| `KILO_DISABLE_PROJECT_CONFIG` | Skips project config files and `.kilo/` directories. |
| `KILO_DISABLE_CLAUDE_CODE` | Disables `CLAUDE.md` and `.claude/skills/` discovery (`KILO_DISABLE_CLAUDE_CODE_PROMPT` and `KILO_DISABLE_CLAUDE_CODE_SKILLS` control each individually). |
| `KILO_DISABLE_AUTOUPDATE` | Disables CLI auto-updates. |
| `KILO_SERVER_PASSWORD` | Sets HTTP Basic Auth password for `kilo serve`. |
| `KILO_SERVER_USERNAME` | Sets HTTP Basic Auth username for `kilo serve` (defaults to `kilo`). |
| `KILO_LOG_LEVEL` | Sets log verbosity (`DEBUG`, `INFO`, `WARN`, `ERROR`). |
| `KILO_PRINT_LOGS` | Set to `1` to mirror server/CLI logs to stderr. |

## Inspect loaded configuration

Use the built-in debug commands instead of guessing which files or rules are active:

```bash
kilo debug config          # Resolved configuration as JSON
kilo debug agent <name>    # Agent configuration details
kilo debug paths           # Global paths (data, config, cache, state)
```
