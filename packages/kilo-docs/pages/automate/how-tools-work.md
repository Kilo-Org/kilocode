---
title: How Tools Work
description: Learn how Kilo Code's tools automate your development workflow
---

# How Tools Work

Kilo Code uses tools to interact with your code and environment. These specialized helpers perform specific actions like reading files, making edits, running commands, or searching your codebase. Tools provide automation for common development tasks without requiring manual execution.

## Tool Workflow

Describe what you want to accomplish in natural language, and Kilo Code will:

1. Select the appropriate tool based on your request
2. Check the tool against your permission rules
3. Execute the tool and show you the results
4. Continue this process until your task is complete

## Tool Categories

| Category | Purpose | Tool Names |
|:---|:---|:---|
| Read | Access file content and code structure | `read`, `glob`, `grep` |
| Edit | Create or modify files and code | `edit`, `write`, `apply_patch` |
| Execute | Run commands and perform system operations | `bash` |
| Web | Fetch and search web content | `webfetch`, `websearch` |
| Workflow | Manage task flow and sub-agents | `question`, `task`, `todowrite`, `plan`, `skill` |

## Example: Using Tools

Here's how a typical tool interaction works:

{% callout type="info" title="Tool Approval UI" %}
When a tool requires approval, you see a permission prompt in the **Permission Dock** at the bottom of the chat. You can approve once, approve always (saves to config), or deny.
{% /callout %}

**User:** Create a file named `greeting.js` that logs a greeting message

**Kilo Code:** (Proposes the `write` tool)

In the VS Code extension and CLI, the `write` tool runs without prompting under the default permissions. In the JetBrains plugin, Kilo shows the file path and proposed content for review — click **Approve** to execute or **Deny** to cancel.

## Tool Safety and Approval

Every tool use is subject to a permission check. The default `code` agent starts from a catch-all `"*": "allow"` baseline, so most tools run without prompting. The permission evaluator falls back to **`ask`** only when no rule matches. Modes such as `ask` and `plan` apply stricter, read-only defaults.

**Default permissions by tool:**

| Tool(s) | Default |
|:---|:---|
| `read`, `glob`, `grep` | `allow`; `read` asks for `*.env` and `*.env.*` files, while `*.env.example` is allowed |
| `edit`, `write`, `apply_patch` | `allow` in CLI and VS Code (`edit` permission); `ask` in the JetBrains plugin |
| `bash` | `ask` per command, with an allowlist of common read-only and basic file/build commands (still asks when reading `.env` files) |
| `external_directory` | `ask` outside the project (internal whitelisted directories are excluded) |
| `task`, `webfetch`, `websearch`, `todowrite`, `skill` | `allow` |
| `question` | `allow` in primary agents; `deny` for non-interactive subagents |
| `doom_loop` | `ask` |

To change these defaults, set rules in your config or approve a tool at runtime. See [Auto-approving actions](/docs/getting-started/settings/auto-approving-actions) for the full rules and platform-specific settings.

**At runtime**, the **Permission Dock** floating UI in the chat panel shows each pending approval. For each tool call you can:

- **Approve once** — execute this call only
- **Approve always** — save an `allow` rule to your config so future matching calls are auto-approved
- **Deny** — cancel the tool call

To override permissions in your config file:

```jsonc
{
  "permission": {
    "edit": "ask",
    "bash": {
      "*": "ask",
      "git status *": "allow",
      "rm *": "deny"
    }
  }
}
```

This safety mechanism ensures you maintain control over which files are modified, what commands are executed, and how your codebase is changed.

## Core Tools Reference

| Tool Name | Description | Category |
|:---|:---|:---|
| `read` | Reads file contents with line numbers | Read |
| `glob` | Finds files by glob pattern | Read |
| `grep` | Searches file contents with regex | Read |
| `edit` | Makes precise text replacements in a file | Edit |
| `write` | Creates new files or overwrites existing ones | Edit |
| `apply_patch` | Applies unified diffs (used with certain models) | Edit |
| `bash` | Runs shell commands | Execute |
| `webfetch` | Fetches a URL | Web |
| `websearch` | Searches the web (Kilo/OpenRouter users) | Web |
| `question` | Asks you a clarifying question with selectable options | Workflow |
| `task` | Spawns a sub-agent session | Workflow |
| `todowrite` | Creates and updates a session TODO list | Workflow |
| `plan` | Enters structured planning mode | Workflow |
| `skill` | Invokes a reusable skill (Markdown instruction module) | Workflow |

## Learn More About Tools

For more detailed information about each tool, including complete parameter references and advanced usage patterns, see the [Tool Use Overview](/docs/automate/tools) documentation.
