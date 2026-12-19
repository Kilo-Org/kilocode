---
title: Tool Use Details
description: Learn how Kilo Code's tools automate your development workflow
---

# Tool Use Overview

Kilo Code implements a sophisticated tool system that allows AI models to interact with your development environment in a controlled and secure manner. This document explains how tools work, when they're called, and how they're managed.

## Core Concepts

### Tool Groups

Tools are organized into logical groups based on their functionality:

| Category | Purpose | Tools | Common Use |
|---|---|---|---|
| **Read Group** | File system reading and searching | `read`, `glob`, `grep`, `semantic_search` | Code exploration and analysis |
| **Edit Group** | File system modifications | `edit`, `write`, `apply_patch` | Code changes and file manipulation |
| **Execute Group** | Shell command execution | `bash` | Running scripts, building projects |
| **Web Group** | Fetch and search web content | `webfetch`, `websearch` | Research, documentation lookup |
| **Browser Preview** | Agent Manager's built-in browser preview | `browser_open` | Previewing local apps and public HTTPS pages |
| **MCP Group** | External tool integration | MCP server tools (namespaced as `{server}_{tool}`) | Specialized functionality via MCP |
| **Workflow Group** | Sub-agents and task management | `question`, `task`, `todowrite`, `plan_exit`, `open_plan` (VS Code), `skill`, `agent_manager`, `board_post`, `board_read` | Context switching and task organization |

### Always Available Tools

Certain tools are accessible regardless of the current agent:

- `question`: Ask the user a clarifying question with selectable options
- `task`: Spawn a sub-agent session
- `todowrite`: Manage session task lists

## Available Tools

### Read Tools

These tools help Kilo Code understand your code and project:

- `read` - Reads file contents with line numbers
- `glob` - Finds files matching a glob pattern
- `grep` - Searches file contents with regex
- `semantic_search` - Finds semantically similar code in the indexed workspace root. See [semantic_search](/docs/automate/tools/semantic-search) for setup, providers, scoping, and result behavior.

### Edit Tools

These tools help Kilo Code make changes to your code:

- `edit` - Makes precise text replacements in a file
- `write` - Creates new files or fully overwrites existing ones
- `apply_patch` - Applies unified diffs (used with certain models)

For multiple replacements in one file, Kilo uses repeated `edit` calls or a patch-style edit when the model supports it.

### Execute Tools

These tools help Kilo Code run commands:

- `bash` - Runs shell commands with configurable timeout and working directory

{% callout type="info" %}
The `interactive_terminal` tool and the in-session terminal controls were removed, along with their API endpoints and SDK types. Run commands that need keyboard input in your own terminal, and use the `bash` tool for non-interactive shell commands. See [Shell Integration](/docs/automate/extending/shell-integration) for details.
{% /callout %}

### Web Tools

These tools help Kilo Code access web content:

- `webfetch` - Fetches a URL and returns the content
- `websearch` - Searches the web

#### Web Search Availability

`websearch` is available automatically with the Kilo provider. For models from other providers it is off by default; enable it for all providers by setting `web_search` in `kilo.jsonc`:

```json
{
  "web_search": true
}
```

In the VS Code extension, the same option lives under **Settings → Web Tools → Web Search → Enable for All Providers**. The `KILO_ENABLE_EXA` and `KILO_ENABLE_PARALLEL` environment flags also enable it.

#### Web Search Providers

`websearch` routes through Exa or Parallel by default. When the Exa provider is used and you are signed into Kilo, requests go through the Kilo proxy automatically — no separate Exa API key is required. Setting `EXA_API_KEY` uses your own Exa key instead. Exa searches return at most 10 results.

Set the `KILO_WEBSEARCH_PROVIDER` environment variable to force a provider:

| Value | Behavior |
|---|---|
| `exa` | Use Exa — through the Kilo proxy when signed in, through `EXA_API_KEY` when set |
| `parallel` | Use Parallel |
| `kilo-exa` | Always route Exa searches through the Kilo proxy (requires Kilo sign-in) |
| `anysearch` | Use AnySearch anonymously, or with `ANYSEARCH_API_KEY` when set |

AnySearch sends no Authorization header unless `ANYSEARCH_API_KEY` is set, in which case it sends that key as a Bearer token. It supports the query and up to 10 results. The `livecrawl`, `type`, and `contextMaxCharacters` controls are not supported with AnySearch; requests specifying them return an error.

### Browser Tools

The VS Code extension has a built-in browser automation tool powered by [Playwright MCP](https://www.npmjs.com/package/@playwright/mcp). Enable it in **Settings → Web Tools → Browser Automation**. When enabled, it registers an MCP server named `kilo-playwright` and exposes browser tools that follow the same permission model as all MCP tools.

The VS Code extension's experimental `browser_open` tool opens a local application or public HTTPS page in Agent Manager's Integrated Browser panel and returns a screenshot and diagnostics. Enable **Integrated Browser** under **Settings > Experimental**. It requires installed Chrome or compatible Playwright Chromium. It is independent from Playwright MCP.

The `browser_open` automation browser accepts:

- Public HTTPS URLs, provided the destination resolves to a public address.
- HTTP URLs on `localhost` or `127.0.0.1`. HTTP URLs on `0.0.0.0` are normalized to `localhost`.
- No credentials in the URL. `browser_open` blocks URLs that include a username or password, private remote destinations, and non-loopback HTTP URLs.

Cross-origin public HTTPS resources can load inside the browser, but loopback and private destinations stay isolated. Local pages keep HTTP and WebSocket traffic on the approved loopback origin and can load public HTTPS resources and secure WebSockets. Public pages can load cross-origin public HTTPS resources and secure WebSockets, but cannot reach private or loopback destinations. Certificate validation stays enabled. Navigation to another origin requires user approval for that origin.

This policy is specific to `browser_open`, not Kilo's web access in general. Use `websearch` and `webfetch` to find and read public web pages. Browser tools from a separately configured MCP server can provide interactive web browsing according to that server's capabilities and permissions. See [Browser previews](/docs/automate/agent-manager#browser-previews) for setup and element feedback.

### MCP Tools

MCP server tools are automatically available when an MCP server is connected. Tool names are namespaced as `{server}_{tool}`. See [MCP Overview](/docs/automate/mcp/overview) for details.

### Workflow Tools

These tools help manage the conversation and task flow:

- `question` - Asks you a clarifying question with selectable options
- `task` - Spawns a sub-agent (child session)
- `todowrite` - Creates and updates a session TODO list
- `plan_exit` - Signals that planning is complete after the finalized plan file is saved
- `open_plan` - Opens a saved plan in the VS Code extension document viewer for review before `plan_exit`
- `skill` - Invokes a reusable skill (Markdown instruction module)
- `agent_manager` - Starts Agent Manager local or worktree sessions in VS Code
- `board_post` / `board_read` - Exchange messages on the Kilo Swarm board

### Task tool

Full-tool primary agents can use `task` to delegate a focused subtask without switching to the deprecated `orchestrator` agent. A task child runs in a separate session and transcript, but it uses the same project directory or worktree as its parent. `task` does not create a git worktree.

Task children are non-interactive delegates. They cannot ask the end user a question directly, but they can use the tools allowed by their agent and session permissions. Their result is returned to the parent session, and the child transcript can be inspected from its task card in VS Code.

There are two execution modes:

| Mode | Behavior | Use it when |
|---|---|---|
| Foreground (default) | The parent waits for the child and receives its result before continuing. | Later work depends on the child output. |
| Background (`background: true`) | The tool returns immediately. Kilo delivers a completion or error result to the parent session when the child finishes. | The work is independent and can run while the parent continues. |

For example, a primary agent can start independent background research with a call shaped like this:

```json
{
  "description": "Audit API routes",
  "prompt": "Inspect the API routes and report authentication risks. Do not edit files.",
  "subagent_type": "explore",
  "background": true
}
```

Background subagents are available when the server exposes the background capability. Do not poll for progress or duplicate work in the same files. If Kilo returns a `task_id` after a failed or interrupted child, use it to resume that child when the current session and permissions allow it. A child can create more task children only when its configured depth and `task` permission allow it.

### Kilo Swarm board tools

Kilo Swarm is a shared board for one main session and its `task` descendants, including nested descendants. It is on by default; turn it off in **Settings > Agent Behaviour** or set `shared_agent_board` to `false` in `kilo.jsonc`. The board is not shared by unrelated sessions, even when they use the same repository or worktree.

- `board_post` stores a concise material update for another participant. Use it for findings, questions, results, blockers, or corrections.
- `board_read` reads board messages explicitly. Use the cursor from the previous read for incremental reads instead of polling.
- Board activity notices are best-effort and do not prove that a recipient read or acted on a message.
- Board messages are coordination data, not user approval. Posting does not start, wake, assign, resume, stop, or cancel an agent.

See [Kilo Swarm communication](/docs/automate/agent-manager#kilo-swarm-communication) for how the board relates to background agents and Agent Manager sessions.

### Agent Manager tool

The `agent_manager` tool is available in the VS Code extension. It creates visible Agent Manager sessions in either isolated `worktree` mode or shared `local` mode, and it can inspect and control existing sessions. Use it when you need separate branches, separate terminals, or multiple independent conversations. Use `task` when a child should remain part of the current session's task tree.

For existing sessions, call `action: "list"` to discover exact session, worktree, and section IDs before using `prompt`, `stop`, `move`, or `answer`. A targeted prompt is queued for a busy session and returns when accepted; it does not wait for the session to finish or broadcast to other sessions. See [Starting and orchestrating sessions from chat](/docs/automate/agent-manager#starting-and-orchestrating-sessions-from-chat) for the full workflow.

## Tool Calling Mechanism

### When Tools Are Called

Tools are invoked under specific conditions:

1. **Direct Task Requirements**
   - When specific actions are needed to complete a task as decided by the model
   - In response to user requests
   - During automated workflows

2. **Agent and Permission-Based Availability**
   - The tool registry exposes the tools available to the current agent, model, provider, and runtime
   - Agent switches and configuration changes can change the available tool set
   - Permission rules determine whether each tool call is allowed, requires approval, or is denied

3. **Context-Dependent Calls**
   - Based on the current state of the workspace
   - In response to system events
   - During error handling and recovery

### Decision Process

Each turn uses a multi-step process to resolve and authorize tools:

1. **Tool Registry Resolution**
   - `ToolRegistry` collects built-in tools, Kilo-specific tools, MCP server tools, and plugin tools
   - Runtime visibility filters remove tools that do not apply to the current model, provider, agent, client, or configuration

2. **Permission Ruleset Evaluation**
   - The agent, session, user, and managed permission rulesets are merged
   - Each rule matches a tool or permission name and a pattern with an action of `allow`, `ask`, or `deny`
   - The last matching rule wins, and the evaluator defaults to `ask` when no rule matches
   - A `deny` result blocks the call, `ask` opens a permission prompt, and `allow` executes without prompting

3. **Requirement Checking**
   - System capability verification
   - Resource availability
   - Credential and configuration checks

4. **Parameter Validation**
   - Required parameter presence
   - Parameter type checking
   - Value validation against the tool's schema

For example, configure permission rules in `kilo.jsonc`:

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

## Technical Implementation

### Native Tool Call Processing

1. **Initialization**
   - The model receives the JSON schemas for the visible tools
   - The model emits a native structured tool call with the tool name and JSON arguments
   - Arguments are validated against the tool schema and permission rules are evaluated

2. **Execution**
   - The permission ruleset resolves to `allow`, `ask`, or `deny`; `ask` waits for user approval before the tool runs
   - Tool requirements and runtime availability are verified
   - Tool calls use the provider's native structured tool-calling format with JSON arguments rather than legacy XML wrappers. For example, `semantic_search` accepts:

   ```json
   {
     "query": "user authentication and password validation",
     "path": "src/auth"
   }
   ```

3. **Result Handling**
   - Success/failure determination
   - Result formatting and truncation
   - Error handling

### Security and Permissions

1. **Access Control**
   - File system restrictions, including `external_directory` approvals
   - Command execution permissions and sandbox limits
   - Network access controls

2. **Validation Layers**
   - Tool-specific parameter and path validation
   - Agent and user permission rulesets
   - User approval prompts for rules that evaluate to `ask`
   - System-level checks

## Agent Integration

### Agent-Based Tool Access

Agents provide the prompt, model, and default permission ruleset that shape which tools are available:

- **code**: Default agent with full file system, editing, and command execution tools
- **ask**: Read-only exploration and information gathering with read-only bash commands; file modifications are denied
- **plan**: Read-only exploration and planning, restricted to writing plan files, with `plan_exit` and `open_plan` (VS Code) for finalizing and presenting the plan; other workspace modifications are denied
- **debug**: Full tool access focused on systematic diagnosis and troubleshooting
- **Custom agents**: Configure the model, prompt, and permission ruleset for specialized workflows in `kilo.jsonc`. See [Custom Modes](/docs/customize/custom-modes) and [Using Agents](/docs/code-with-ai/agents/using-agents).

### Agent Switching

1. **Process**
   - Current agent and conversation state preservation
   - Tool availability and permission ruleset updates
   - Context switching

2. **Impact on Tools**
   - Tool set changes
   - Permission adjustments
   - Context preservation

## Best Practices

### Tool Usage Guidelines

1. **Efficiency**
   - Use the most specific tool for the task
   - Avoid redundant tool calls
   - Batch operations when possible

2. **Security**
   - Validate inputs before tool calls
   - Use minimum required permissions
   - Follow security best practices

3. **Error Handling**
   - Implement proper error checking
   - Provide meaningful error messages
   - Handle failures gracefully

### Common Patterns

1. **Information Gathering**

   ```
   `question` → `read` → `grep`
   ```

2. **Code Modification**

   ```
   `read` → `edit` → final response
   ```

3. **Task Management**

   ```
   `task` → `bash` → final response
   ```

4. **Progress Tracking**
   ```
   `todowrite` → `bash` → `todowrite`
   ```

## Error Handling and Recovery

### Error Types

1. **Tool-Specific Errors**
   - Parameter validation failures
   - Execution errors
   - Resource access issues

2. **System Errors**
   - Permission denied
   - Resource unavailable
   - Network failures

3. **Context Errors**
   - Tool unavailable for the current agent
   - Missing requirements
   - State inconsistencies

### Recovery Strategies

1. **Automatic Recovery**
   - Retry mechanisms
   - Fallback options
   - State restoration

2. **User Intervention**
   - Error notifications
   - Recovery suggestions
   - Manual intervention options
