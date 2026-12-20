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
| Read | Access file content and code structure | `read`, `glob`, `grep`, `semantic_search` |
| Repository Research | Inspect dependencies and external source code (opt-in) | `repo_clone`, `repo_overview` |
| Edit | Create or modify files and code | `edit`, `write`, `apply_patch` |
| Execute | Run commands and perform system operations | `bash`, `execute` |
| Context and Code Intelligence | Inspect session context and query language servers (experimental) | `lsp`, `get_context_info`, `compact` |
| Web | Fetch and search web content | `webfetch`, `websearch` |
| Browser | Preview local apps and public HTTPS pages (VS Code) | `browser_open` |
| MCP | Connect external tools | `{server}_{tool}` |
| Workflow | Manage task flow and sub-agents | `question`, `task`, `todowrite`, `plan_exit`, `open_plan`, `skill`, `agent_manager`, `board_post`, `board_read` |
| Session and Scheduling | Recall sessions, manage memory, and schedule work | `kilo_local_recall`, `kilo_memory_recall`, `kilo_memory_save`, `agent_manager_models`, `background_process`, `schedule_wakeup`, `cancel_wakeup`, `cron_create`, `cron_list`, `cron_delete`, `goal`, `goal_report` |
| Delivery and Review | Suggest reviews and deliver results to you | `suggest`, `notify_user`, `send_file`, `link_pr`, `chart` |
| Media and Notebook | Generate images and edit VS Code notebooks | `generate_image`, `notebook_read`, `notebook_edit`, `notebook_execute` |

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
| `semantic_search` | Finds semantically similar code in the indexed workspace root | Read |
| `repo_clone` | Clones or refreshes a git repository into Kilo's managed cache and returns the local path for inspection; enable with `KILO_EXPERIMENTAL_SCOUT` or `KILO_EXPERIMENTAL` | Repository Research |
| `repo_overview` | Summarizes a cloned repository or local directory, including ecosystems, dependency files, package manager, entrypoints, and a structure tree; enable with `KILO_EXPERIMENTAL_SCOUT` or `KILO_EXPERIMENTAL` | Repository Research |
| `edit` | Makes precise text replacements in a file | Edit |
| `write` | Creates new files or overwrites existing ones | Edit |
| `apply_patch` | Applies unified diffs (used with certain models) | Edit |
| `bash` | Runs shell commands with configurable timeout and working directory | Execute |
| `execute` | Runs a confined orchestration script with access to connected MCP tools (Code Mode); enable with `KILO_EXPERIMENTAL_CODE_MODE` or `experimental.code_mode: true` | Execute |
| `lsp` | Queries language servers for definitions, references, hover information, symbols, implementations, and call hierarchy; enable with `KILO_EXPERIMENTAL_LSP_TOOL` or `KILO_EXPERIMENTAL` | Context and Code Intelligence |
| `get_context_info` | Reports the current session's context, including agent, model, message counts, token usage, context limit, and remaining tokens; enable with `KILO_EXPERIMENTAL_CONTEXT_TOOLS` or `KILO_EXPERIMENTAL` | Context and Code Intelligence |
| `compact` | Summarizes conversation history after the current turn to free context space; enable with `KILO_EXPERIMENTAL_CONTEXT_TOOLS` or `KILO_EXPERIMENTAL` | Context and Code Intelligence |
| `webfetch` | Fetches a URL and returns its content | Web |
| `websearch` | Searches the web (enabled automatically for the Kilo provider) | Web |
| `browser_open` | Opens a local app or public HTTPS page in Agent Manager's Integrated Browser and returns a screenshot and diagnostics; VS Code experimental tool | Browser |
| `{server}_{tool}` | Tools exposed by a connected MCP server | MCP |
| `question` | Asks you a clarifying question with selectable options; registered for clients with question UI (`app`, `cli`, `desktop`, and `vscode`) | Workflow |
| `task` | Spawns a sub-agent session | Workflow |
| `todowrite` | Creates and updates a session TODO list | Workflow |
| `plan_exit` | Signals that planning is complete after the finalized plan file is saved | Workflow |
| `open_plan` | Opens a saved plan in the VS Code document viewer for review before `plan_exit` | Workflow |
| `skill` | Invokes a reusable skill (Markdown instruction module) | Workflow |
| `agent_manager` | Starts and controls Agent Manager local or worktree sessions in VS Code | Workflow |
| `board_post` | Posts a message to the Kilo Swarm board for coordination | Workflow |
| `board_read` | Reads messages from the Kilo Swarm board | Workflow |
| `kilo_local_recall` | Searches and reads past local conversations for the current project and its worktrees; permission defaults to `ask` | Session and Scheduling |
| `kilo_memory_recall` | Searches Kilo's local project memory; visible only when project memory is enabled | Session and Scheduling |
| `kilo_memory_save` | Saves, corrects, or forgets durable project memory; visible only when project memory is enabled | Session and Scheduling |
| `agent_manager_models` | Searches models and reasoning variants for `agent_manager` sessions or a `task` subagent model override | Session and Scheduling |
| `background_process` | Starts, monitors, lists, inspects, stops, and restarts long-running background processes; registered in the CLI and VS Code | Session and Scheduling |
| `schedule_wakeup` | Schedules a future point at which Kilo resumes the session with a prompt; registered in the CLI and VS Code | Session and Scheduling |
| `cancel_wakeup` | Lists and cancels wakeups scheduled for the current session; registered in the CLI and VS Code | Session and Scheduling |
| `cron_create` | Schedules a recurring or one-shot task that resumes the session with a prompt; registered in the CLI and VS Code | Session and Scheduling |
| `cron_list` | Lists scheduled tasks for the current session; registered in the CLI and VS Code | Session and Scheduling |
| `cron_delete` | Deletes a scheduled task by ID; registered in the CLI and VS Code | Session and Scheduling |
| `goal` | Starts or resumes a session Goal so Kilo keeps working toward one objective across turns; registered in the CLI and VS Code | Session and Scheduling |
| `goal_report` | Reports the active session Goal as complete or blocked with a reason | Session and Scheduling |
| `suggest` | Suggests a local code review after implementation work; registered in the CLI and VS Code and denied by default unless the active agent allows it | Delivery and Review |
| `notify_user` | Sends a push notification to your Kilo mobile app; available only when remote sessions are enabled | Delivery and Review |
| `send_file` | Sends one local file (up to 4 MiB) to your Kilo app; available only when the session is connected to Kilo cloud | Delivery and Review |
| `link_pr` | Links the session to a pull request or merge request URL; registered in the CLI when PR linking is enabled | Delivery and Review |
| `chart` | Renders a Chart.js v4 chart; registered in VS Code | Delivery and Review |
| `generate_image` | Generates a new image from a text prompt or edits an existing image through the Kilo Gateway or OpenRouter; enable with `experimental.image_generation: true` | Media and Notebook |
| `notebook_read` | Reads a live, possibly unsaved VS Code notebook and returns a content revision for edits; enabled in the VS Code extension with `experimental.native_notebook_tools: true` | Media and Notebook |
| `notebook_edit` | Creates a VS Code notebook or inserts, replaces, and deletes cells; enabled in the VS Code extension with `experimental.native_notebook_tools: true` | Media and Notebook |
| `notebook_execute` | Executes a cell in a VS Code notebook and returns its outputs; enabled in the VS Code extension with `experimental.native_notebook_tools: true` | Media and Notebook |

## Learn More About Tools

For more detailed information about each tool, including complete parameter references and advanced usage patterns, see the [Tool Use Overview](/docs/automate/tools) documentation.
