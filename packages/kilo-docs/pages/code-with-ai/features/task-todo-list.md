---
title: "Task Todo List"
description: "Track and manage tasks with AI-generated todo lists"
---

# Task Todo List

Task Todo Lists create persistent checklists that track multi-step work right in your chat interface.

Complex workflows have lots of moving parts. Without structure, it's easy to miss steps, duplicate work, or forget what comes next. Kilo Code maintains a todo list as it works so you can see progress and what comes next.

{% image src="/docs/img/screenshot-tests/kilo-vscode/visual-regression/composite-webview/todo-write-docs-overview-chromium-linux.png" alt="Task Todo List overview showing a todowrite checklist card in Kilo Code" width="420" /%}

## How todo lists are triggered

Kilo Code creates a todo list proactively when:

- A task requires multiple distinct steps
- The work is non-trivial and benefits from planning
- You provide multiple tasks or ask for a todo list
- You are working in a built-in agent that supports todo lists, such as `code`, `plan`, or `debug`
- New instructions arrive during an active task

You can also ask Kilo to "use the `todowrite` tool" or "create a todo list". Kilo decides what goes in the list and updates it as work progresses.

## How todo lists are updated

Todo lists are managed with the [`todowrite` tool](/docs/automate/tools). Each update replaces the entire checklist with the latest view of the task.

Kilo updates the list when:

- New steps are discovered
- Items start, finish, or are reprioritized
- You explicitly ask for a todo list

## Where todo lists appear

### Session Dock

A progress chip above the prompt shows how many items are done and the item Kilo works on now. While Kilo works, the chip sits next to the working indicator. When the session is idle, it sits next to the session actions. Click the chip to open a popover with the full list.

{% image src="/docs/img/screenshot-tests/kilo-vscode/visual-regression/chat/chat-view-session-dock-todo-states-chromium-linux.png" alt="Todo progress chip in the session dock, next to the working indicator and session actions" width="420" /%}

### Chat tool cards

Each `todowrite` call appears as a todo checklist card in chat. The card is read-only and shows all items and their statuses. For long lists, updates that change only a few nearby items render a compact card centered on the changed region, with counts for hidden items above and below.

{% image src="/docs/img/screenshot-tests/kilo-vscode/visual-regression/composite-webview/todo-write-compact-update-chromium-linux.png" alt="Compact todowrite update card for a long todo list" width="420" /%}

## Task statuses

Kilo uses four statuses:

- **Pending** — not started (empty checkbox)
- **In progress** — currently working (yellow dot)
- **Completed** — finished (green checkmark)
- **Cancelled** — no longer needed

{% image src="/docs/img/task-todo-list/not-started.png" alt="Pending todo item with empty checkbox" width="300" /%}
{% image src="/docs/img/task-todo-list/in-progress.png" alt="In progress todo item with yellow dot indicator" width="300" /%}
{% image src="/docs/img/task-todo-list/complete.png" alt="Completed todo item with green checkmark" width="300" /%}

Kilo keeps exactly one item `in_progress` while work remains and marks items `completed` only after the work is done.

## Editing todo lists

Todo lists are read-only in chat and in the Session Dock. To change the list, ask Kilo to add, remove, reorder, or update items; Kilo applies the change through a new `todowrite` call.

## Common questions

**"Can I create my own todo lists?"**
Yes. Ask Kilo to use the `todowrite` tool. Kilo stays in control of the content and workflow.

**"What about simple tasks?"**
Kilo typically skips todo lists for simple tasks. The overhead isn't worth it.

**"Why can't I directly edit the list?"**
Kilo maintains authority over task management to ensure consistent progress tracking. You provide input and Kilo executes.

## Permissions and settings

Todo access is controlled by the `todoread` and `todowrite` permissions. Configure them in either place:

- In the VS Code extension, go to **Settings → Auto Approve** and set `todoread / todowrite` to **Allow**, **Ask**, or **Deny**.
- In `kilo.jsonc`, set `permission.todowrite` or `permission.todoread`:

```json
{
  "permission": {
    "todoread": "allow",
    "todowrite": "allow"
  }
}
```

When `todowrite` is set to **Deny**, Kilo cannot create or update todo lists. When set to **Ask**, Kilo asks for approval before each update. See [Auto-Approving Actions](/docs/getting-started/settings/auto-approving-actions) for the shared permission model and glob patterns.

{% callout type="tip" title="Pro tip: Auto-approval" %}
**What it does**: Automatically approves todo list updates without confirmation prompts.

**When to use it**: Long workflows where constant interruptions slow you down.

**How to enable it**: Set `todowrite` to **Allow** in the [auto-approval settings](/docs/getting-started/settings/auto-approving-actions).

**The catch**: Less control, but faster execution.
{% /callout %}
