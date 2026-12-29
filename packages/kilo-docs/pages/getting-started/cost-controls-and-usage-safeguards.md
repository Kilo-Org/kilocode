---
title: "Cost Controls and Usage Safeguards"
description: "How to prevent runaway agent usage, reduce token consumption, choose the right model, and govern spend at the individual and organization level"
---

# Cost Controls and Usage Safeguards

## Overview

How much you spend with Kilo Code is shaped by several factors working together:

- **Model selection** — frontier models cost significantly more per token than efficient or free tiers
- **Prompt and context size** — every token in your system prompt, conversation history, file attachments, and tool definitions is billed as input
- **Number of agent steps and tool calls** — each step the agent takes (read a file, run a command, write code) generates its own request
- **Repeated retries or loops** — a stuck agent that keeps retrying the same failing step multiplies your cost
- **Background and automated tasks** — long-running or unattended tasks accumulate cost without immediate visibility
- **Session length** — long sessions carry more conversation history into every new request

No single control eliminates cost on its own. The most effective approach combines model selection, context management, task scope, and account-level monitoring together.

This page covers the controls currently available in Kilo Code. For a direct overview of Auto Model tiers and token optimization tips, see [Cost Efficiency & Model Selection](/docs/getting-started/rate-limits-and-costs).

---

## Preventing Loops and Runaway Usage

### Doom loop protection

When the agent enters a repeated failure cycle — attempting the same action multiple times without making progress — Kilo pauses and asks for permission before continuing. This is controlled by the `doom_loop` permission, which defaults to `ask`.

**Where to configure:** Settings → Auto-Approve (VS Code) or the `permission.doom_loop` key in `kilo.jsonc` (CLI).

**When to use:** Leave this at `ask` (the default) unless you are running fully unattended automation in a controlled environment. Setting it to `deny` blocks recovery entirely; `allow` lets loops continue without interruption.

### Per-tool approval controls

Every action Kilo takes — reading files, editing code, running shell commands, launching sub-agents — is governed by the permission system. Each tool can be set to `allow`, `ask`, or `deny`. When set to `ask`, Kilo pauses before executing and you can approve or reject that specific action.

**Where to configure:** Settings → Auto-Approve (VS Code) or the `permission` section in `kilo.jsonc` (CLI). See [Auto-Approving Actions](/docs/getting-started/settings/auto-approving-actions) for the full list of available permissions.

**When to use:** Keep `bash` set to `ask` by default for unfamiliar tasks. You can allow specific safe command prefixes (e.g. `git *`, `npm *`) while keeping everything else at `ask`. This prevents the agent from running expensive or destructive commands in a loop without oversight.

### Runtime auto-approve toggle (VS Code)

A shield button in the prompt controls lets you toggle auto-approve on and off at runtime without opening Settings. When enabled, only eligible pending permission prompts are approved automatically. The state stays synced across the sidebar and open Kilo tabs.

The shield never overrides organization policy or approves every request:

- **Organization-policy approval requests** require a one-time approval and are never auto-approved.
- **Organization-managed manual approvals** (when the organization disables auto-approve) block the control with the notice **Your organization requires manual approvals. Your saved setting is unchanged.** Organization-disabled automatic approval is never bypassed.
- **Unverifiable permission policies** make the control unavailable with the notice **Auto-approve is unavailable until the permission policy can be verified.** Your saved preference is unchanged.
- **Sandbox escalation prompts and skill shell requests** are excluded from automatic approval.

See [Organization-managed permissions](/docs/code-with-ai/platforms/vscode#organization-managed-permissions) for the full member-facing behavior.

**When to use:** Turn it on when working on a well-understood, low-risk task that does not need step-by-step review. Turn it off as soon as you want to pause and review the agent's next actions.

### Credit balance

The gateway checks your balance before each request that uses Kilo credits. If your balance is zero or negative, you need to add credits before starting another paid request. Requests already in progress can still incur charges.

On seat-based plans, members draw from the [organization's shared balance](/docs/gateway/usage-and-billing#organization-accounts) without individual daily caps.

For individual accounts, top up at [app.kilo.ai/profile](https://app.kilo.ai/profile) or with the **Top up** button in the VS Code extension's Profile view. See [Adding Credits](/docs/getting-started/adding-credits) for all credit purchase options.

### Session cost alert

Set a per-session USD threshold to show a non-blocking alert when a session's cumulative cost crosses it. The alert does not stop the session: **Continue** dismisses it and suppresses further alerts for that threshold in the current session, while **Stop** aborts the session.

- Enter a whole-dollar amount from 1 upward. Fractional positive values round up to the next whole dollar, and `0` or an empty value disables the alert.
- **VS Code:** **Settings → Auto-Approve → Session Cost Alert** (`kilo-code.new.maxCost`).
- **CLI TUI:** run `/cost-alert <amount|off>` (alias `/cost`). In the CLI TUI the threshold is shared across all sessions in the current TUI run and is not saved to `kilo.jsonc`, so `/cost-alert off` or `/cost-alert 0` disables the alert for the rest of the TUI run.

### Spend alerts

You can set up separate alerts for your personal account and each organization. Alerts notify you about spending without blocking requests.

Two rule kinds are available, and you can switch each one on or off on its own:

- **Threshold crossing** — fires when spending in a rolling 24-hour, 7-day, or 30-day window crosses the amount you set.
- **Hourly spike** — fires when one hour's spend exceeds a set multiple (1x to 50x) of the usual rate, based on the previous 14 days of hourly usage. The rule needs at least one day of history.

Each rule can email billing contacts and send push notifications to the Kilo mobile app. To receive push notifications, sign in to the app and enable **Spend alerts**. You can turn them off without silencing agent notifications.

**Where to configure:** the spend view at [app.kilo.ai](https://app.kilo.ai), or the same view in the Kilo mobile app. For an organization, owners, admins, and billing managers can manage the alerts.

### Free model rate limits

[Free model rate limits](/docs/gateway/usage-and-billing#free-model-rate-limits) apply per account when you're signed in and per IP address for anonymous requests. If you reach the limit, the gateway returns HTTP 429. Wait before retrying or switch to a paid model.

### Practical recommendations

- **Define a narrow scope before starting.** "Fix the null pointer in `processData`" generates far fewer steps than "keep fixing everything that looks wrong." Specificity reduces both steps and cost.
- **Ask the agent to stop and report after a stage.** Phrases like "analyze the problem and summarize your findings before making any changes" let you review the plan and cost before committing to implementation.
- **Review plans before allowing broad execution.** Use Plan mode (which cannot modify code) to get a plan first, then switch to Code mode to apply it incrementally.
- **Monitor long-running or unattended tasks.** Check the per-request cost estimates in the chat history as the session progresses. If cost is climbing unexpectedly, pause and review what the agent is doing.
- **Avoid open-ended prompts.** Prompts like "keep trying until it works" or "explore the whole codebase and clean it up" give the agent unlimited scope to continue generating steps.

---

## Reducing Context and Token Usage

### Start a new session when the topic changes

Conversation history accumulates with every turn. When you finish a task and move on to something unrelated, starting a new session resets the context to just your system prompt and instructions — significantly cheaper than carrying the full prior conversation.

### Keep prompts focused

Concise, specific prompts cost fewer tokens. Instead of pasting large blocks of background, describe what you need in plain terms and let the agent ask for files if it needs them. Repeating context you already provided earlier in the session is rarely necessary.

### Use `@file` and `@folder` mentions selectively

Attaching an entire folder sends every file in it as input tokens, even if only one or two files are relevant. Use `@file` with specific paths rather than broad directory mentions. When reviewing a bug, include only the file containing the bug and its closest dependencies.

### Exclude generated, build, and vendor directories

Kilo automatically skips a set of directories including `node_modules`, `dist`, `build`, `.git`, `__pycache__`, `.cache`, and `vendor`. You can add additional paths using **permission deny rules** in `kilo.jsonc` or using a `.kilocodeignore` file at your workspace root.

```jsonc
{
  "permission": {
    "read": {
      "*": "allow",
      "coverage/**": "deny",
      ".next/**": "deny"
    }
  }
}
```

**Where to configure:** `kilo.jsonc` (VS Code / CLI). See [.kilocodeignore](/docs/customize/context/kilocodeignore) for full details.

### Compact long conversations

When a conversation grows long, use `/compact` in the chat (also searchable as `smol` or `condense`) to summarize the history and free up context space. Kilo replaces older conversation turns with an anchored summary that captures your goal, constraints, progress, and next steps.

Auto-compaction is **enabled by default** — Kilo automatically compacts when approaching the context window limit so you do not need to intervene manually.

**Where to configure:** Toggle auto-compaction in **Settings → Context** (VS Code) or set `compaction.auto` in `kilo.jsonc`. Configure the trigger threshold with `compaction.threshold_percent` (e.g. `80` to compact at 80% of the model's context window).

You can also configure a cheaper model specifically for compaction, so summarization does not consume frontier model tokens:

```jsonc
{
  "agent": {
    "compaction": {
      "model": "anthropic/claude-haiku-4-5"
    }
  }
}
```

See [Context Condensing](/docs/customize/context/context-condensing) for full configuration options.

### Keep max output tokens conservative

Every token you allocate to model output reduces how much conversation history can remain in the context window. For routine coding tasks, keep the output limit at **16k tokens or below**. Raise the limit only for tasks where longer responses or extended reasoning are useful, such as Plan or Debug sessions.

**Where to configure:** Set `provider.<id>.models.<model>.limit.output` in `kilo.jsonc`. Output is capped at 32,000 tokens by default; set the `KILO_EXPERIMENTAL_OUTPUT_TOKEN_MAX` environment variable to change that default ceiling. See [Token Limits](/docs/code-with-ai/agents/custom-models#token-limits-limit) for details.

### Truncate large tool output

When a tool response exceeds `tool_output.max_lines` (default `2000`) or `tool_output.max_bytes` (default `51200`, about 50 KB), Kilo writes the full output to disk and returns a truncated preview. Lower these limits to keep long test logs, search results, and file reads from crowding the context window.

```jsonc
{
  "tool_output": {
    "max_lines": 500,
    "max_bytes": 10240
  }
}
```

See [Context Condensing](/docs/customize/context/context-condensing) for related context-management options.

### Use project instructions efficiently

Encode recurring guidance — coding standards, project conventions, preferred libraries — in your `AGENTS.md` or custom instructions once. This avoids repeating the same context in every prompt, and prompt caching means stable instructions are served from cache at a discounted rate on supported providers.

### Disable unused MCP servers

MCP tool definitions are included in the system prompt sent with every request. If you are not using MCP features, disable MCP servers in **Settings → Agent Behaviour → MCP Servers**. This can meaningfully reduce per-request system prompt size.

See [MCP Overview](/docs/automate/mcp/overview) for details.

### Prompt caching

Kilo automatically applies prompt caching on supported providers. Repeated context — your system prompt, stable file contents, and tool definitions — is reused from cache at a discounted rate. No configuration is required to benefit from this.

---

## Choosing Models for Specific Tasks

Different tasks benefit from different model characteristics. Routing work to the right model reduces cost without sacrificing quality.
Kilo has auto-models that can help you control costs; more information is available in [Auto Model](/docs/code-with-ai/agents/auto-model).

### Practical examples by task type

| Task type | Suggested approach |
|---|---|
| Quick questions, syntax lookups, simple formatting | `kilo-auto/efficient` or a lightweight model |
| Routine edits, test generation, straightforward refactors | `kilo-auto/efficient` or a mid-tier model |
| Complex debugging, tracing unexpected behavior | `kilo-auto/frontier` or a strong reasoning model; Debug mode |
| Architecture planning, design decisions | `kilo-auto/frontier`; Plan mode |
| Repository-wide analysis or search | A model with a large context window (256K+); Plan mode |
| Code review and summarization | `kilo-auto/efficient` or a cost-effective model |
| Automated background tasks (CI, scripting) | `kilo-auto/efficient` or `kilo-auto/free` |

### Manually selecting a model

Use the **model selector dropdown** in the Kilo Code chat interface to switch models for the current session. In the CLI, pass the `--model` flag to `kilo run` or use the model picker in the TUI (`Ctrl+X m` or `/models`).

### Configuring a model per agent or mode

You can set a default model for each agent (Code, Plan, Debug, or a custom subagent) independently:

- **VS Code:** Settings → Models → Model per Mode, or edit `kilo.jsonc` directly.
- **CLI:** Set `agent.<name>.model` in `kilo.jsonc`.

```jsonc
{
  "subagent_model": "kilo-auto/efficient",
  "agent": {
    "code": {
      "model": "kilo-auto/efficient",
      "steps": 20
    },
    "plan": {
      "model": "kilo-auto/frontier"
    }
  }
}
```

This lets you run cost-effective models for implementation while automatically routing planning tasks to a more capable model. `subagent_model` sets the default model for all Task-tool subagents; if it is unset or unavailable, subagents inherit the calling agent's model. `agent.<name>.steps` caps how many agentic iterations an agent may take in a turn before it must return a text-only response, which bounds the cost of a single task.

### Organization-level model restrictions

Enterprise organizations can restrict which models team members may use. See [Enterprise Cost Controls](#enterprise-cost-controls) below.

For full guidance on model selection, see the [Model Selection Guide](/docs/code-with-ai/agents/model-selection).

---

## Enterprise Cost Controls

The following controls are available to organizations and, where noted, are exclusive to Enterprise plans.

### Model access controls (Enterprise only)

Enterprise organization owners and admins can block specific models or entire providers for all team members using the **Providers & Models** page in the dashboard. The system uses a blocklist approach — everything is allowed by default, and admins explicitly block what should not be accessible.

Blocking a provider blocks all current and future models from that provider. Filters are available for:

- Policy and requirement (including model data policy and OpenRouter requirements)
- Region (inference region for models and providers)
- Headquarters (provider headquarters country)
- Specific model ID

**Owners** and **Admins** can modify model access controls on the **Models**, **Providers**, and **Advanced policies** tabs. **Owners**, **Admins**, and **Billing Managers** can edit **Auto routing** settings. Individual members cannot override organization-level restrictions.

**Where to configure:** Dashboard → Providers and Models (Enterprise only). See [Model Access Controls](/docs/collaborate/enterprise/model-access-controls).

**How it helps:** Prevents accidental use of high-cost frontier models; enforces data residency or compliance requirements; limits cost surface by allowing only approved models.

### Shared credit pool and auto top-up

All organization members draw from a single shared credit balance. Administrators can configure:

- **Auto top-up:** Replenish credits when usage or a requested credit-funded service triggers a top-up below the threshold (minimum $50 balance, minimum $100 purchase). Expiration and balance viewing alone never trigger a charge
- **Minimum balance alerts:** Email notifications when the balance drops below a configured amount

**Where to configure:** Dashboard → Billing.

### Usage analytics

The **Usage** page of the organization dashboard provides:

- Cost, requests, average cost per request, tokens, and active users for the selected scope and time period (today, yesterday, past week, month, or year)
- Usage broken down by features, models, projects, and users, plus a trends chart, a detailed usage table with CSV export, and a by-project view
- Per-user attribution — individual usage statistics visible to Owners, Admins, and Billing Managers

This gives administrators visibility into which team members, models, and projects are driving the majority of spend.

Sign in with ChatGPT requests are included. Filter **Usage → Provider → `openai-chatgpt`** to isolate those requests and token totals. Cost is **$0** for every request.

**Where to access:** [app.kilo.ai](https://app.kilo.ai) → Usage page.

### Administrative permissions

**Owners** and **Admins** can modify model access controls on the **Models**, **Providers**, and **Advanced policies** tabs; **Owners**, **Admins**, and **Billing Managers** can edit **Auto routing** settings. **Owners**, **Admins**, and **Billing Managers** can view per-user usage data.

---

## Recommended Configurations

### Cost-conscious individual developer

- Use `kilo-auto/efficient` as the default model
- Switch to `kilo-auto/free` for low-stakes questions and exploration
- Enable auto-compaction (on by default); set `compaction.threshold_percent: 80` to compact earlier
- Set `limit.output` for your models to 16k tokens or below
- Keep `doom_loop` permission at `ask`
- Start a new session whenever you switch to an unrelated task
- Use `@file` mentions with specific paths instead of `@folder` for whole directories
- Disable any MCP servers you are not actively using

### Developer working on a large repository

- Use Plan mode for initial codebase exploration — it cannot modify code, keeping exploration cost lower
- Use `@file` mentions with specific paths instead of attaching whole directories
- Add generated and build directories to permission deny rules (`coverage/**`, `.next/**`, etc.)
- Configure a cheap model for compaction (`anthropic/claude-haiku-4-5` or equivalent)
- Consider using a model with a large context window (256K+) for cross-file analysis tasks
- Break large tasks into focused sub-tasks rather than asking for a single comprehensive change

### Team using multiple models

- Assign `kilo-auto/efficient` to Code and Debug agents for everyday work
- Assign `kilo-auto/frontier` to the Plan agent for planning tasks
- Set `kilo-auto/efficient` as the compaction model for all agents
- If on an Enterprise plan, use Providers & Models to block high-cost models that are not needed for your team's typical work

```jsonc
{
  "agent": {
    "code": { "model": "kilo-auto/efficient" },
    "debug": { "model": "kilo-auto/efficient" },
    "plan": { "model": "kilo-auto/frontier" },
    "compaction": { "model": "kilo-auto/efficient" }
  }
}
```

### Maximum-constraint starter configuration

The snippet below is a ready-to-copy `kilo.jsonc` that turns on every available cost-control knob at its most restrictive setting. Drop it into your project root (or your global `~/.config/kilo/kilo.jsonc`) and adjust individual values upward as you get comfortable with how each one behaves.

{% callout type="tip" %}
This configuration combines `kilo-auto/efficient` for most agents with `kilo-auto/free` for exploration and background summarization.
{% /callout %}

```jsonc
{
  "$schema": "https://app.kilo.ai/config.json",

  // ── Model selection ──────────────────────────────────────────────────────
  // Route all requests through the two lowest-cost Kilo Auto tiers.
  // kilo-auto/efficient: lowest-cost paid tier (classifies each request by
  //   difficulty and routes to the cheapest benchmark-proven model).
  "model": "kilo-auto/efficient",
  "subagent_model": "kilo-auto/efficient", // default model for Task-tool subagents

  // ── Per-agent model and step limits ─────────────────────────────────────
  // Assign the cheapest suitable tier to each agent and cap how many
  // agentic iterations it may take before it must produce a text-only reply.
  // Raise `steps` for agents that need more room; lower it to tighten cost.
  "agent": {
    "code": {
      "model": "kilo-auto/efficient",
      "steps": 20 // hard cap on agentic iterations per turn
    },
    "plan": {
      "model": "kilo-auto/efficient",
      "steps": 10
    },
    "debug": {
      "model": "kilo-auto/efficient",
      "steps": 20
    },
    "ask": {
      "model": "kilo-auto/efficient",
      "steps": 5
    },
    "orchestrator": {
      "model": "kilo-auto/efficient",
      "steps": 10
    },
    "explore": {
      "model": "kilo-auto/free",  
      "steps": 15
    },
    "general": {
      "model": "kilo-auto/efficient",
      "steps": 15
    },
    // Dedicated agents for background summarization 
    "compaction": { "model": "kilo-auto/free" },
    "title":      { "model": "kilo-auto/free" },
    "summary":    { "model": "kilo-auto/free" }
  },

  // ── Compaction (context management) ─────────────────────────────────────
  // Auto-compact aggressively to keep conversation history short and cheap.
  "compaction": {
    "auto": true,              // enable automatic compaction (default: true)
    "threshold_percent": 50,   // compact when context reaches 50% full (default: unset)
    "prune": true,             // prune old tool outputs to recover context space
    "tail_turns": 1,           // keep only 1 recent user-turn verbatim after compaction
    "preserve_recent_tokens": 2000, // cap on tokens preserved verbatim from recent turns
    "reserved": 8000           // token buffer reserved so compaction itself doesn't overflow
  },

  // ── Tool output truncation ───────────────────────────────────────────────
  // Clip large tool responses early so they don't bloat the context window.
  // Increase these if the agent needs more output (e.g. long test logs).
  "tool_output": {
    "max_lines": 500,    // default: 2000 lines
    "max_bytes": 10240   // default: 51200 bytes (~50 KB)
  },

  // ── Permission safeguards ────────────────────────────────────────────────
  // "ask" means Kilo pauses and requires your approval before executing.
  // This prevents runaway loops from autonomously consuming tokens or making
  // irreversible changes. Flip individual entries to "allow" once you trust them.
  "permission": {
    "bash":       "ask",  // shell commands (highest risk of runaway cost)
    "edit":       "ask",  // file writes and edits
    "task":       "ask",  // launching sub-agents (each sub-agent = extra LLM requests)
    "webfetch":   "ask",  // outbound HTTP fetches
    "websearch":  "ask",  // web search calls
    "doom_loop":  "ask"   // repeated-failure loop detection — always keep at "ask" or "deny"
  },
}
```

Use it as a starting point, then relax individual settings (for example, setting `permission.edit` to `"allow"` for a trusted project, or raising `compaction.threshold_percent` to `70` if compaction feels too aggressive) as you build confidence in how the agent behaves. For the full option reference, see [Configuration](/docs/getting-started/settings), [Context Condensing](/docs/customize/context/context-condensing), [Auto-Approving Actions](/docs/getting-started/settings/auto-approving-actions), and [Custom Subagents](/docs/customize/custom-subagents).

---

## Troubleshooting Unexpected Usage

If your spend is higher than expected:

- **Check your usage dashboard** at [app.kilo.ai/usage](https://app.kilo.ai/usage) for a breakdown by features, models, projects, and users
- **Review the model in use** — an accidental switch to a frontier model for routine tasks can significantly raise costs
- **Look for long sessions** — sessions that were never compacted carry their full history as input tokens on every request; use `/compact` to reset them
- **Check MCP server configuration** — unused MCP servers add tool definitions to every system prompt
- **Review permission settings** — auto-approving all actions with no `doom_loop` guard removes the friction that normally slows down runaway loops

For further reading: [4 Levers to Take Control of Your AI Spend](https://blog.kilo.ai/p/4-spend-levers)

## Related

- [Cost Efficiency & Model Selection](/docs/getting-started/rate-limits-and-costs) — Auto Model tier comparison, rate limits, and per-request cost calculation
- [Auto Model](/docs/code-with-ai/agents/auto-model) — Full details on each Auto Model tier and routing strategy
- [Context Condensing](/docs/customize/context/context-condensing) — How compaction works and all configuration options
- [Auto-Approving Actions](/docs/getting-started/settings/auto-approving-actions) — Permission system reference for VS Code and CLI
- [Model Access Controls](/docs/collaborate/enterprise/model-access-controls) — Enterprise model and provider blocklist configuration
- [Usage & Billing](/docs/gateway/usage-and-billing) — Gateway billing mechanics and organization controls
