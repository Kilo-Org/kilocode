---
title: "Auto-Approving Actions"
description: "Configure automatic approval settings for Kilo Code operations"
---

# Auto-Approving Actions

{% callout type="danger" %}
**Security Warning:** Auto-approve settings bypass confirmation prompts, giving Kilo Code direct access to your system. This can result in data loss, file corruption, or worse. Command line access is particularly dangerous, as it can potentially execute harmful operations that could damage your system or compromise security. Only enable auto-approval for actions you fully trust.
{% /callout %}

Auto-approve settings speed up your workflow by eliminating repetitive confirmation prompts, but they significantly increase security risks. The VS Code extension, JetBrains plugin, and CLI share the same permission model; choose the tab that matches how you configure Kilo Code. In the JetBrains plugin, the same rules are configured under **Settings → Tools → Kilo Code → Auto-Approve**.

{% callout type="note" %}
**Editing project config while a session is running:** Kilo caches project-level `kilo.jsonc` / `kilo.json` (in `.kilo/`) when it first loads a workspace, and does not re-read it on every prompt. If you add, change, or remove a project permission rule while the backend is already running, reload the VS Code window (or start a fresh CLI session) for the change to take effect. Until then, Kilo keeps using the previously loaded rules — so an auto-approved call may still cite a project rule you just edited. Global config (`~/.config/kilo/`) is reloaded automatically.
{% /callout %}

{% tabs %}
{% tab label="VSCode" %}

## Overview

The extension uses a granular, per-tool permission system. You can configure permissions through the **Settings → Auto Approve** tab, which provides a UI with per-tool **Allow / Ask / Deny** dropdowns.

The UI reads and writes to the same `kilo.jsonc` config files used by the CLI, so changes made in either place are reflected in both.

## Permission Levels

Each tool permission can be set to one of three values:

| Value | Behavior |
|---|---|
| `"allow"` | The tool runs automatically without prompting |
| `"ask"` | Kilo pauses and asks for approval before running the tool |
| `"deny"` | The tool is blocked entirely |

When no rule matches a permission check, the default action is `ask`.

## Available Tool Permissions

The Auto Approve tab lists the following tool-specific permissions. Some tools are grouped together in the UI and share a single permission level:

| Permission | Controls |
|---|---|
| `external_directory` | Accessing files outside the project directory |
| `bash` | Executing shell commands |
| `read` | Reading file contents |
| `edit` | Editing existing files |
| `glob` | File pattern matching / searching by name |
| `grep` | Searching file contents by regex |
| `task` | Launching sub-agents |
| `agent_manager` | Starting Agent Manager sessions, inspecting managed sessions, and prompting an existing managed session |
| `skill` | Loading specialized skills |
| `lsp` | Language server protocol operations |
| `todoread` / `todowrite` | Reading and updating the todo list |
| `websearch` | Performing web searches |
| `webfetch` | Fetching content from URLs |
| `doom_loop` | Allowing the agent to continue after repeated failures |

## Runtime Permission Requests

When a tool is set to `"ask"`, Kilo pauses and displays a permission prompt:

| Option | Behavior |
|---|---|
| **Run** | Allow this specific invocation |
| **Deny** | Reveal an optional feedback field |
| **Reject** | Block this specific invocation and send any feedback to the agent |

In the feedback field, describe what the agent should change before it retries. Press `Enter` to post the rejection, `Shift+Enter` to add a newline, or `Escape` to cancel.

Use the shield button in the prompt controls to toggle runtime auto-approve for permission prompts without opening Settings. When enabled, the shield is highlighted and pending permission prompts are approved automatically. The runtime state stays synced across the sidebar, open Kilo tabs, and Agent Manager session views.

Expand **Manage Auto-Approve Rules** to add commands or patterns to your allowed or denied lists. These rules are then appended to the bottom of the approval rules in settings and the config file. Selecting a saved rule's check or cross control again removes it from the global config, so the pattern asks again. A row shows a state indicator instead of controls when this prompt cannot change it: a workspace config file supplies it, a broader entry in the merged global config already supplies the same action for the pattern, the saved action comes from a bare tool-wide value that another config file holds, or a home-relative entry (`~/…` or `$HOME/…`) in the merged global config or a workspace config file may decide the pattern after its home prefix is resolved. The indicator's accessible name states the saved action before the config-managed wording.

For the `agent_manager` tool, runtime approvals use the requested capability as the pattern: `worktree`, `local`, `overview`, `prompt`, `stop`, `move`, or `answer`. Prompting, stopping, moving, or answering a managed session requires its own explicit capability approval the first time, even when a broad Agent Manager allow rule already exists.

## MCP Tool Permissions

MCP tools use the same `allow` / `ask` / `deny` permission system as built-in tools. Each MCP tool's permission key is its namespaced name: `{server}_{tool}` (e.g. `github_create_pull_request`). You can use glob patterns like `github_*` for broad rules.

For full details and examples, see [MCP Tool Permissions](/docs/automate/mcp/using-in-kilo-code#auto-approve-tools).

## Defaults

Most tools default to `"*": "allow"` for a smooth out-of-the-box experience. Notable exceptions that prompt by default:

- **`bash`** — shell commands prompt unless the command matches the default allowlist (for example, `ls`, `cat`, `grep`, common `git` read commands such as `git status`, and file operations such as `cp`, `mv`, `mkdir`, and `tar`)
- **`.env` files** — reading `.env` files prompts for approval. Files matching `*.env.*` (e.g., `.env.local`, `.env.production`) also trigger an ask, while `*.env.example` is explicitly allowed. Shell commands that print a file's lines ask as well when they read one of these files. A file reader such as `cat`, `head`, or `less` is covered in any argument position, including a glob, a quoted name, or a path inside a directory; a search command such as `grep` or `rg` is covered when the name is an argument after its search term: in any argument position when the name is `.env`, `.env.*`, or matches `*.env.*`, and as the last argument when it matches `*.env`. A last argument that only ends in `.env`, such as a search term, gets the same level. A stream filter such as `tr` asks when its input is redirected from one of these files. The sample file stays allowed on its own.
- **`external_directory`** — accessing files outside the project prompts for approval
- **`doom_loop`** — prompts when the agent enters a repeated failure cycle
- **Project memory and transcript recall tools** — `kilo_memory_recall`, `kilo_memory_save`, and `kilo_local_recall` prompt before reading or writing saved project memory and past session transcripts
- **`browser_open`** — opening a page in the Integrated Browser prompts for approval (VS Code extension only)
- **Notebook tools** — `notebook_read`, `notebook_edit`, and `notebook_execute` prompt when `experimental.native_notebook_tools` is enabled
- **MCP tools in read-only agents** — MCP tools prompt by default in read-only agents such as Plan and Ask
- **`edit` (JetBrains plugin only)** — file edits prompt for approval. This is a plugin default, not an environment override: set `permission.edit` in your global or project `kilo.jsonc`, or use **Settings → Tools → Kilo Code → Auto-Approve**, to change it.

{% /tab %}
{% tab label="CLI" %}

## Overview

The CLI uses a granular, per-tool permission system configured in `kilo.jsonc`. Instead of broad categories like "read" or "write," each tool has its own permission level with glob-pattern rules for fine-grained control.

## Permission Levels

Each tool permission can be set to one of three values:

| Value | Behavior |
|---|---|
| `"allow"` | The tool runs automatically without prompting |
| `"ask"` | Kilo pauses and asks for approval before running the tool |
| `"deny"` | The tool is blocked entirely |

When no rule matches a permission check, the default action is `ask`.

## Available Tool Permissions

Permissions are configured under the `permission` key in `kilo.jsonc`. The following tool-specific permission levels are available:

| Permission | Controls |
|---|---|
| `external_directory` | Accessing files outside the project directory |
| `bash` | Executing shell commands |
| `read` | Reading file contents |
| `edit` | Editing existing files |
| `glob` | File pattern matching / searching by name |
| `grep` | Searching file contents by regex |
| `task` | Launching sub-agents |
| `skill` | Loading specialized skills |
| `lsp` | Language server protocol operations |
| `todoread` / `todowrite` | Reading and updating the todo list |
| `websearch` | Performing web searches |
| `webfetch` | Fetching content from URLs |
| `doom_loop` | Allowing the agent to continue after repeated failures |

## Glob-Pattern Rules

Instead of a simple `"allow"` or `"deny"`, each tool can use glob-pattern rules for granular control. Patterns are matched against the tool's arguments (command strings, file paths, etc.), and the last matching rule wins.

### Rule Precedence

Permission rules are evaluated in config order. When more than one rule matches the requested permission and target pattern, the last matching rule wins.

Put broad fallbacks first and exceptions after them:

```json
{
  "permission": {
    "bash": {
      "*": "ask",
      "uv *": "allow"
    }
  }
}
```

With that config, `uv pip install ...` is allowed because `uv *` appears after the catch-all `*`.

If you put the catch-all last, it overrides the earlier specific rule:

```json
{
  "permission": {
    "bash": {
      "uv *": "allow",
      "*": "ask"
    }
  }
}
```

With that config, `uv pip install ...` asks because the later `*` rule also matches.

### Example: Shell Commands

Allow git commands automatically, but prompt for everything else:

```json
{
  "permission": {
    "bash": {
      "*": "ask",
      "git *": "allow"
    }
  }
}
```

### Example: File Reading

Prompt before reading `.env` files, but allow all other reads:

```json
{
  "permission": {
    "read": {
      "*": "allow",
      "*.env": "ask"
    }
  }
}
```

### Example: Blocking Dangerous Commands

Deny `rm -rf` commands, allow common dev commands, and ask for anything else:

```json
{
  "permission": {
    "bash": {
      "*": "ask",
      "rm -rf *": "deny",
      "npm *": "allow",
      "bun *": "allow",
      "git *": "allow"
    }
  }
}
```

## Per-Agent Permission Overrides

Different agents can have different permission levels. Override the default permissions for a specific agent under the `agent.<name>.permission` key:

```json
{
  "permission": {
    "bash": { "*": "ask" }
  },
  "agent": {
    "code": {
      "permission": {
        "bash": { "*": "ask", "git *": "allow" }
      }
    },
    "plan": {
      "permission": {
        "bash": { "*": "deny" }
      }
    }
  }
}
```

In this example, the `code` agent can run `git` commands automatically and asks for other shell commands, while the `plan` agent cannot run shell commands at all.

## Markdown Agent Files

If you define agents in Markdown files, the `permission` frontmatter uses the same `allow` / `ask` / `deny` values and glob patterns as `kilo.jsonc`:

```markdown
---
description: Reviews code for quality and best practices
mode: subagent
permission:
  bash:
    "*": ask
    "git *": allow
  read:
    "*": allow
    "*.env": ask
---
```

This is the same permission shape described in [Agent Permissions](/docs/customize/agent-permissions), just shown in the agent-file format.

## Runtime Permission Requests

When a tool is set to `"ask"`, Kilo pauses and displays a permission prompt. You have three options:

| Option | Behavior |
|---|---|
| **Allow once** | Allow this specific invocation only |
| **Allow always** | Save an allow rule for the matching tool or pattern in your global config |
| **Reject** | Block this specific invocation; you can add optional feedback that the agent uses to adjust before retrying |

For shell commands, saved approvals are written under `permission.bash` and apply across CLI sessions.

## Defaults

Most tools default to `"*": "allow"` for a smooth out-of-the-box experience. Notable exceptions that prompt by default:

- **`bash`** — shell commands prompt unless the command matches the default allowlist (for example, `ls`, `cat`, `grep`, common `git` read commands such as `git status`, and file operations such as `cp`, `mv`, `mkdir`, and `tar`)
- **`.env` files** — reading `.env` files prompts for approval. Files matching `*.env.*` (e.g., `.env.local`, `.env.production`) also trigger an ask, while `*.env.example` is explicitly allowed. Shell commands that print a file's lines ask as well when they read one of these files. A file reader such as `cat`, `head`, or `less` is covered in any argument position, including a glob, a quoted name, or a path inside a directory; a search command such as `grep` or `rg` is covered when the name is an argument after its search term: in any argument position when the name is `.env`, `.env.*`, or matches `*.env.*`, and as the last argument when it matches `*.env`. A last argument that only ends in `.env`, such as a search term, gets the same level. A stream filter such as `tr` asks when its input is redirected from one of these files. The sample file stays allowed on its own.
- **`external_directory`** — accessing files outside the project prompts for approval
- **`doom_loop`** — prompts when the agent enters a repeated failure cycle
- **Project memory and transcript recall tools** — `kilo_memory_recall`, `kilo_memory_save`, and `kilo_local_recall` prompt before reading or writing saved project memory and past session transcripts
- **MCP tools in read-only agents** — MCP tools prompt by default in read-only agents such as Plan and Ask
- **`edit` (JetBrains plugin only)** — file edits prompt for approval. This is a plugin default, not an environment override: set `permission.edit` in your global or project `kilo.jsonc`, or use **Settings → Tools → Kilo Code → Auto-Approve**, to change it.

## MCP Tool Permissions

MCP tools use the same `allow` / `ask` / `deny` permission system as built-in tools. Each MCP tool's permission key is its namespaced name: `{server}_{tool}` (e.g. `github_create_pull_request`). You can use glob patterns like `github_*` for broad rules.

For full details and examples, see [MCP Tool Permissions](/docs/automate/mcp/using-in-kilo-code#auto-approve-tools).

## Full Configuration Example

{% callout type="info" %}
This is a custom example showing the available configuration options — it does not represent the shipped defaults.
{% /callout %}

```json
{
  "permission": {
    "read": { "*": "allow", "*.env": "ask" },
    "edit": { "*": "allow", "*.env": "ask" },
    "glob": { "*": "allow" },
    "grep": { "*": "allow" },
    "list": { "*": "allow" },
    "bash": { "*": "ask", "git *": "allow", "npm *": "allow" },
    "task": { "*": "allow" },
    "skill": { "*": "allow" },
    "lsp": { "*": "allow" },
    "todoread": { "*": "allow" },
    "todowrite": { "*": "allow" },
    "webfetch": { "*": "allow" },
    "websearch": { "*": "allow" },
    "external_directory": { "*": "ask" },
    "doom_loop": { "*": "ask" }
  },
  "agent": {
    "code": {
      "permission": {
        "bash": { "*": "ask", "git *": "allow", "npm *": "allow" }
      }
    }
  }
}
```

{% /tab %}
{% /tabs %}
