---
title: "Kilo v2 Configuration"
description: "Configure Kilo v2 with kilo.json(c) and cli.json: file locations, precedence, v1-to-v2 key mapping, Kilo settings, and environment variables."
noindex: true
---

# Configuration

Kilo v2 splits configuration into two surfaces:

- **`kilo.json` / `kilo.jsonc`** (server and workspace config): models, agents, commands, skills, permissions, policies, MCP servers, plugins, providers, and Kilo features (`sandbox`, `indexing`, `session_sync`, and more).
- **`~/.config/kilo/cli.json`** (terminal client config): themes, keybindings, leader key, sidebar, diffs, notifications, and terminal UI settings. Global only.

{% callout type="info" title="Coming from Kilo v1?" %}
Existing supported v1 keys in `kilo.json(c)` continue to load automatically without modifying your files. You can update to native v2 syntax gradually.
{% /callout %}

## File locations and precedence

Kilo reads JSON or JSONC (JSONC supports comments and trailing commas). In global and project directory roots, `kilo.jsonc` wins over `kilo.json`. Inside a project's `.kilo/` directory and in the managed system directory, `kilo.json` wins over `kilo.jsonc`.

Configuration loads in order from lowest to highest precedence:

| Precedence | Scope | Path |
|---|---|---|
| 1 (lowest) | Global directory | `~/.config/kilo/kilo.json(c)` (or `$XDG_CONFIG_HOME/kilo/`, or `KILO_CONFIG_DIR`) |
| 2 | Explicit config file | Path set in `KILO_CONFIG` |
| 3 | Project directories | Current directory and each ancestor up to the git worktree root (or filesystem root outside git). All direct `kilo.json(c)` files load farthest-to-nearest first, then all `.kilo/kilo.json(c)` files farthest-to-nearest (so `.kilo/` overrides direct files, and nearer files win within each pass). |
| 4 | Inline JSON | `KILO_CONFIG_CONTENT` |
| 5 | Managed system policy | `/etc/kilo/kilo.json(c)` (Linux), `/Library/Application Support/kilo/kilo.json(c)` (macOS), `%ProgramData%\kilo\kilo.json(c)` (Windows) |
| 6 (highest) | macOS MDM preferences | `/Library/Managed Preferences/[<user>/]ai.opencode.managed.plist` |

A linked git worktree reads its own project config first, then falls back to the primary checkout for keys the worktree does not set.

For ordinary settings, the nearest config wins. For `policies`, broader authority wins so user and project files cannot relax managed or organization denials. See [Enterprise](/docs/v2/enterprise).

Config strings support `{env:NAME}` and `{file:path}` variable substitution. Saving a config file hot-reloads changes automatically without restarting Kilo.

## Config directories

Kilo scans the global directory and each discovered project `.kilo/` directory for file-based definitions:

| Content | Path pattern |
|---|---|
| Commands | `{command,commands}/**/*.md` (relative path without `.md` becomes `/name`) |
| Agents | `{agent,agents}/**/*.md` (`{mode,modes}/*.md` always load as primary agents) |
| Skills | `{skill,skills}/<id>/SKILL.md` (nested up to 6 levels) or flat `{skill,skills}/*.md`; also `.claude/skills/` and `.agents/skills/` |
| Plugins | `{plugin,plugins}/*.{ts,js}` or a plugin package directory |
| Instructions | `AGENTS.md` (with per-directory `CLAUDE.md` fallback) plus paths/globs in `instructions` |

There is no `workflows/` directory in v2. Move v1 workflow files to `.kilo/commands/<name>.md`.

## Native v2 `kilo.jsonc` example

```jsonc
{
  "model": "kilo/anthropic/claude-sonnet-4.5",
  "default_agent": "code",
  "permissions": [
    { "action": "shell", "resource": "*", "effect": "ask" },
    { "action": "shell", "resource": "git status *", "effect": "allow" },
    { "action": "shell", "resource": "rm -rf *", "effect": "deny" },
    { "action": "read", "resource": "secrets/*", "effect": "ask" }
  ],
  "policies": [
    { "action": "provider.use", "resource": "openai", "effect": "deny" }
  ],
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
          "catalog": 30000,
          "execution": 30000
        }
      }
    }
  },
  "plugins": [
    "@acme/kilo-plugin",
    { "package": "./plugins/local", "options": {} }
  ],
  "worktree": {
    "directory": "worktrees"
  }
}
```

## v1 to v2 key mapping

| v1 key | Native v2 key | Notes |
|---|---|---|
| `permission` and `tools` | `permissions` | Ordered array of `{ action, resource, effect }` where the last match wins. Put broad `"*"` rules first. Action renames: `bash` -> `shell`, `task` -> `subagent`, `write`/`patch` -> `edit`. |
| `agent` and `mode` | `agents` | `prompt` -> `system`, `disable` -> `disabled`, `maxSteps` -> `steps`, `model` + `variant` -> `provider/model#variant`. |
| `small_model` | `agents.title.model` | Configures the model used for session titles. |
| `command` | `commands` | `subtask` -> `subagent`. |
| `provider` | `providers` | `npm` -> `package` (with `aisdk:` prefix for AI SDK packages), `api` -> `settings.baseURL`, `options` split into `settings`, `headers`, `body`. |
| `mcp.<name>` | `mcp.servers.<name>` | `enabled: false` -> `disabled: true`; OAuth keys use `snake_case`; `timeout` supports `{ startup, catalog, execution }`. |
| `skills.{paths,urls}` | `skills` | Single ordered array of paths and URLs. |
| `compaction.preserve_recent_tokens` | `compaction.keep.tokens` | `compaction.reserved` -> `compaction.buffer` (number or percentage string like `"15%"`). `prune` and `tail_turns` are removed. |
| `plugin` | `plugins` | Package-and-options tuple becomes `{ package, options }`. Local paths must be directories. |
| `enabled_providers` / `disabled_providers` | `policies` | Expressed as `provider.use` allow/deny statements. |
| `snapshot` | `snapshots` | Boolean value unchanged. |
| `autoupdate` | `update` | `false` -> `"disable"`, `"notify"` -> `"notify"`, `true` -> `"auto"`. |
| `attachment` | `media` | Nested `image` fields keep the same names. |
| `reference` | `references` | Entry shapes unchanged. |

## Permissions quick rules

`permissions` is an ordered array of `{ action, resource, effect }` (`allow`, `ask`, or `deny`):

- The **last matching rule wins**, so put broad rules before specific overrides.
- Unmatched actions prompt (`ask`).
- A `deny` on `resource: "*"` hides that tool from the model.
- Top-level `permissions` apply to every agent; an agent's own `permissions` append after them and take precedence (except read-only ceilings on `ask`, `plan`, and `explore`).
- `external_directory` defaults to `allow` on `code` in v2. Add `{ "action": "external_directory", "resource": "*", "effect": "ask" }` to restore the v1 prompt.
- MCP tools match `<server>_<tool>` (for example `github_*`).

## Kilo-specific settings

Kilo adds these top-level keys to `kilo.json(c)`:

| Key | Effect |
|---|---|
| `indexing` | Configures codebase indexing and `semantic_search` (`enabled`, `provider`, `model`, `vectorStore`: `lancedb` or `qdrant`, search tuning). See [Codebase Indexing](/docs/customize/context/codebase-indexing). |
| `sandbox` | `{ enabled, network: "allow"\|"deny", writable_paths, allowed_hosts }`. Only global config (or `KILO_CONFIG_CONTENT`) can set `writable_paths` and `allowed_hosts`; project configs can only enable the sandbox or tighten `network` to `"deny"`. See [Sandboxing](/docs/getting-started/settings/sandboxing). |
| `session_sync` | Default on (global config only). Syncs signed-in sessions; manage with `kilo sync status\|enable\|disable\|flush`. |
| `remote_control` | Allows Kilo Cloud to drive local sessions (also `/remote` or `kilo remote`). |
| `privacy_mode` | Blurs account email, balance, and team in the TUI. Any `true` in any config enables it. |
| `hide_prompt_training_models` | Hides Gateway models that may train on prompts and denies provider data collection. |
| `shared_agent_board` | Default on. Exposes `board_read` and `board_post` when a session and its subagents are actively coordinating. |
| `commit_message` | `{ "prompt": "..." }` overrides the commit-message generation prompt. |
| `reasoning_display` | `expanded`, `preview`, or `headline` (`auto_collapse_reasoning` is deprecated). |
| `terminal_command_display`, `code_edit_display`, `mcp_tool_display`, `code_mode_display` | `expanded` or `collapsed` for VS Code chat tool cards. |
| `auto_approve` | Global config only. Persists auto-approve state across clients (`/auto-approve` or `Ctrl+Alt+A`). Project config can narrow with `false`, never enable it. Explicit denies and interactive prompts still apply. |

## Terminal client settings (`cli.json`)

CLI and TUI preferences live exclusively in `~/.config/kilo/cli.json` (moved with `KILO_CONFIG_DIR`). There is no project-level CLI config.

Common keys include `theme` (`name`, `mode`), `keybinds` (`keybinds.leader` defaults to `ctrl+x`), `leader` (`timeout`, default `2000` ms), `attention` (notifications and sounds, off by default), `diffs`, `session` (`thinking`, `sidebar`, `scrollbar`), `tabs`, `prompt`, `terminal`, `mini`, `animations`, `mouse`, `cursor`, and terminal `plugins`.

Most settings can be toggled interactively via `Ctrl+P` -> **Open settings**; edit `cli.json` directly for custom `keybinds`.

## Environment variables

| Variable | Effect |
|---|---|
| `KILO_CONFIG` | Path to an additional config file. |
| `KILO_CONFIG_DIR` | Overrides the global config directory (`~/.config/kilo/`). |
| `KILO_DB` | Overrides the SQLite session database path. |
| `KILO_CONFIG_CONTENT` | Inline JSON config applied after project directories. |
| `KILO_DISABLE_PROJECT_CONFIG` | Skips project config files and `.kilo/` directories. |
| `KILO_DISABLE_CLAUDE_CODE` | Disables `CLAUDE.md` and `.claude/skills/` discovery (`KILO_DISABLE_CLAUDE_CODE_PROMPT` and `KILO_DISABLE_CLAUDE_CODE_SKILLS` control each individually). |
| `KILO_DISABLE_AUTOUPDATE` | Disables CLI auto-updates. |
| `KILO_SERVER_PASSWORD` | Sets HTTP Basic Auth password for `kilo serve` (also `OPENCODE_PASSWORD`). |
| `OPENCODE_LOG_LEVEL` | Sets log verbosity (`DEBUG`, `INFO`, `WARN`, `ERROR`). Uses the `OPENCODE_` name. |
| `OPENCODE_PRINT_LOGS` | Mirrors server/CLI logs to stderr. Uses the `OPENCODE_` name. |
| `OPENCODE_CLI_CONFIG_CONTENT` | Inline JSON merged over `cli.json`. Uses the `OPENCODE_` name. |

## Inspect loaded configuration

Use the built-in debug commands instead of guessing which files or rules are active:

```bash
kilo debug config   # Effective merged config and loaded sources
kilo debug agents   # Effective agent definitions and permissions
kilo debug paths    # Resolved config, data, state, cache, log, and database paths
```
