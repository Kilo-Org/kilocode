---
title: "Your First Task"
description: "Get up and running with Kilo Code in minutes"
---

# Your First Task

After you [set up Kilo Code](/docs/getting-started/setup-authentication), follow the guide for your platform below.

{% tabs %}
{% tab label="VS Code" %}

## Step by Step Guide

### Step 1: Open Kilo Code

Click the Kilo Code icon in the VS Code Primary Side Bar to open the chat panel. If you don't see the icon, verify the [extension is installed](/docs/getting-started/installing).

### Step 2: Type Your Task

Type a clear, concise description of what you want Kilo Code to do in the chat box. The same examples work here:

- "Create a file named `hello.txt` containing 'Hello, world!'."
- "Write a Python function that adds two numbers."
- "Create an HTML file for a simple website with the title 'Kilo test'"

No special commands or syntax needed—just use plain English.

### Step 3: Send Your Task

Press **Enter** to send.

### Step 4: Review & Approve Actions

Kilo Code analyzes your request and proposes actions. By default, most tools are auto-approved. These actions prompt for confirmation instead: shell commands (`bash`, except commands on the default allowlist), external directory access (`external_directory`), sensitive `.env` file reads, repeated-action loop detection (`doom_loop`), project memory and transcript recall tools, the integrated browser opener (`browser_open`), notebook tools (`notebook_read`, `notebook_edit`, `notebook_execute`) when `experimental.native_notebook_tools` is enabled, and MCP tools in read-only agents such as Plan and Ask. You'll see the tool name and arguments and can approve or reject each action.

To change which actions require approval, open **Settings** (gear icon) and go to the **Auto-Approve** tab. You can set each tool to Allow, Ask, or Deny. See [Auto-Approving Actions](/docs/getting-started/settings/auto-approving-actions) for details.

### Step 5: Iterate and Review

Kilo Code works iteratively. Continue giving feedback or follow-up instructions until your task is complete. The assistant will propose file edits, run commands, and complete your request step by step.

{% /tab %}
{% tab label="JetBrains" %}

## JetBrains Quickstart

### Step 1: Open Kilo Code

Open the **Kilo Code** tool window in your JetBrains IDE to show the chat panel and session list.

### Step 2: Type Your Task

Type a clear, concise description of what you want Kilo Code to do in the prompt. The same examples work here:

- "Create a file named `hello.txt` containing 'Hello, world!'."
- "Write a Python function that adds two numbers."
- "Create an HTML file for a simple website with the title 'Kilo test'"

### Step 3: Send Your Task

Press **Enter** to send.

### Step 4: Review & Approve Actions

Kilo analyzes your request and proposes actions. Actions that need approval show a permission card with the tool name and arguments, where you can approve or reject each request. When your organization manages permissions, some requests allow only **Allow once** or **Reject**.

To change which actions require approval, open **Settings → Tools → Kilo Code** and go to **Auto-Approve**. You can set each tool to Allow, Ask, or Deny. See [Auto-Approving Actions](/docs/getting-started/settings/auto-approving-actions) for details.

### Step 5: Iterate and Review

Kilo works iteratively. Continue giving feedback or follow-up instructions until your task is complete. The assistant proposes file edits, runs commands, and completes your request step by step.

{% /tab %}
{% tab label="CLI" %}

## CLI Quickstart

### Step 1: Open a Terminal

Navigate to your project directory:

```bash
cd /path/to/your/project
```

### Step 2: Launch Kilo

Run the `kilo` command to start the interactive TUI (terminal user interface):

```bash
kilo
```

If this is your first time, run `kilo account login` first to authenticate (see [Authentication](/docs/getting-started/setup-authentication)).

### Step 3: Type Your Task

Type your request in natural language at the prompt. The same examples work here:

- "Create a file named `hello.txt` containing 'Hello, world!'."
- "Write a Python function that adds two numbers."
- "Create an HTML file for a simple website with the title 'Kilo test'"

Press **Enter** to send.

### Step 4: Review & Approve Actions

Kilo analyzes your request and proposes actions. By default, most tools are auto-approved. These actions prompt for confirmation instead: shell commands (`bash`, except commands on the default allowlist), external directory access (`external_directory`), sensitive `.env` file reads, repeated-action loop detection (`doom_loop`), project memory and transcript recall tools, and MCP tools in read-only agents such as Plan and Ask. You'll see the tool name and arguments and can approve or reject each action.

To change permission defaults, configure the `permission` key in your `kilo.jsonc` config file. See [Auto-Approving Actions](/docs/getting-started/settings/auto-approving-actions) for details.

### Step 5: Iterate and Review

Kilo works iteratively. Continue giving feedback or follow-up instructions until your task is complete. The assistant will propose file edits, run commands, and complete your request step by step.

### One-Shot Mode

For quick, non-interactive tasks, use `kilo run`:

```bash
kilo run "add error handling to src/api.ts"
```

Add `--auto` to auto-approve permission prompts that are not explicitly denied (use carefully). It does not approve everything: managed permission requests, skill command batches, and sandbox escalations still require interactive approval and are rejected in non-interactive runs.

```bash
kilo run --auto "fix the failing tests in test/auth.test.ts"
```

{% /tab %}
{% /tabs %}

## What You Can Do Next

Now that you've completed your first task, try these capabilities:

- **[Agents](/docs/code-with-ai/agents/using-agents)** — Switch between specialized agents for coding, architecture, debugging, and more
- **[Git](/docs/code-with-ai/features/git-commit-generation)** — Auto-generate commit messages from your changes

{% callout type="tip" %}
**Accelerate development:** Check out multiple copies of your repository and run Kilo Code on all of them in parallel (using git to resolve any conflicts, same as with human devs). This can dramatically speed up development on large projects.
{% /callout %}
