---
title: "Session Goals"
description: "Keep an agent working toward a single objective with the /goal command"
---

# Session Goals

A session goal keeps one objective in focus across turns. The agent keeps working until it reports the goal complete or blocked, and you can pause, resume, or clear it at any time.

## Starting a goal

{% tabs %}
{% tab label="VS Code" %}

Type `/goal` to enter goal-composer mode, then enter the objective. The composer shows a **Set goal** header, and the send button changes to **Start goal**. The objective can span multiple lines, and you can attach files or images before you send.

To set a goal without entering composer mode, type `/goal <objective>` and send it directly.

{% /tab %}
{% tab label="CLI" %}

Start a goal with an inline objective:

```text
/goal Fix the failing validation tests
```

To treat a control word as the objective, separate it with `--`:

```text
/goal -- pause
```

The `--` delimiter sets the literal objective `pause` instead of pausing the current goal. The VS Code goal composer adds this delimiter for you.

{% /tab %}
{% /tabs %}

An objective can be up to 10,000 characters.

## Goal controls

| Command | Action |
|---|---|
| `/goal <objective>` | Start a goal, or replace the running objective |
| `/goal` | Show the current goal and help text |
| `/goal pause` | Pause active work and keep the objective |
| `/goal resume` | Continue a paused goal, or restart a complete goal |
| `/goal clear` | Remove the saved objective and report |

The CLI and VS Code also show a goal control next to the composer. Select it to pause, resume, or clear the goal. When a goal is complete, the control label is **Restart goal** instead of **Resume**.

## Agent-started goals

The agent can start or resume a goal itself with the `goal` tool. It calls `goal` with `action: "start"` and an objective, or `action: "resume"` to continue the saved goal after a pause, block, or completion.

Unlike `/goal`, the agent's call does not cancel the current response. The goal becomes active and the goal loop continues after the current turn. The `goal` tool is unavailable while a goal is active; pause or clear the goal first. The tool requests the `goal` permission, which is allowed by default. Set `permission.goal` to `ask` or `deny` to require approval or block agent-started goals. Delegated subagent sessions cannot start a goal.

## Goal statuses

| Status | Meaning |
|---|---|
| Active | The agent is working toward the objective |
| Waiting | The goal is suspended on a scheduled wakeup, cron task, or background process and resumes automatically when the wait ends |
| Paused | The objective is saved but not running. Resume to continue |
| Blocked | A request was rejected or execution was blocked. Resolve the blocker, then resume |
| Complete | The working model reported the goal met |

**Complete (model-reported)** means the model reported success. Kilo does not independently verify the result. Review the work before you rely on it.

The objective and the last report stay on the session until you clear the goal. They survive session restarts and forks. Active goals become paused after a backend restart; complete goals stay complete. A waiting goal on a wakeup or cron task keeps its persisted wait across a backend restart and resumes when the wait fires. A goal waiting on a background process is not re-watched after a backend restart, even when the process record is persistent, so it stays waiting without a watcher until you pause and resume it.

## Waiting on time

Waiting on a time-based event is a normal goal action, not a blocker. When the working model completes a `schedule_wakeup` call, a `cron_create` call, or a `background_process` start or monitor that leaves the process running, the goal suspends in the **Waiting** status instead of running another turn. A turn that arms a timer counts as no progress toward completion, so the goal loop pauses until the wait resumes it. Without a backend restart, a background process resumes the goal when it exits, fails, stops, or disappears.

While a goal is waiting, the `question` and `goal` control tools stay unavailable, just as they are during an active goal turn. Do not report a goal `blocked` because a deploy, build, CI job, or other scheduled event has not happened yet. Report `blocked` only when no scheduled wait can carry the goal forward.

If a new goal objective asks to wait for a deploy, build, CI job, or similar time-based event, the first tool call must be `schedule_wakeup`, `cron_create`, or `background_process`. Other tools are unavailable until the goal arms a wait, so the agent schedules instead of exploring the repository, polling, or reporting blocked.

A recurring `cron_create` task keeps firing after it resumes the goal. At the end of each resumed turn, the goal suspends again on the same task and waits for its next occurrence until the task expires or you pause or clear the goal. A wakeup or cron task can be scheduled at most 7 days ahead, a cron task expires 7 days after creation, and a session can hold at most 10 pending wakeups and 10 scheduled cron tasks. Delay-based wakeups have a minimum 10-second delay.

Completing, blocking, pausing, clearing, or replacing a goal cancels its armed wakeup and cron tasks so they cannot resume a goal they no longer belong to. Resuming the same goal keeps the recurring wait the task needs.

## Automatic pauses

Kilo pauses an active goal when progress stops or the session changes direction:

- The agent replies with no successful action and no completion report.
- Work fails, such as a model error or a failed command.
- You press Stop.
- You run a shell command.
- A permission request or tool call is rejected, which marks the goal blocked instead of paused.
- The backend restarts. An active goal becomes paused, a waiting goal on a wakeup or cron task keeps its wait, a goal waiting on a background process is not re-watched and stays waiting until you pause and resume it, and a complete goal stays complete.

A new message you send is not an automatic pause. It takes priority for that turn, then the goal continues toward the objective. Use Stop or `/goal pause` to stop active work.

## Completion reports

During a goal, the working model reports the outcome with the `goal_report` tool:

- `complete` with a reason when the objective is met.
- `blocked` with a reason when a genuine blocker prevents safe progress and no scheduled wait can help.

Only the root goal worker can call `goal_report`. Delegated workers return their findings to the root. The tool uses the permission name `goal_report`, so goal execution keeps the session's existing permission rules, and a rejected permission request blocks the goal.

A report is the model's own report, not independent verification, and Kilo saves it only after the turn finishes without an error or a rejected request.

## Clarification questions

The `question` tool is unavailable during active goal execution and while a goal is waiting, including delegated work. The agent proceeds with safe, reversible decisions instead of asking for clarification. Ordinary chat outside an active or waiting goal keeps the `question` tool.

## Attachments and drafts in VS Code

Goal-composer mode accepts multiline objectives and file or image attachments. If an attachment cannot be read during creation, Kilo keeps the existing goal running and preserves your draft, so you can correct it and try again.

## Limits and integration

- A custom command named `goal` (from your config or a plugin) is reserved for this feature. Kilo ignores it, reports a configuration warning, and makes it available as `/goal:command` instead of running it as `/goal`.
- The goal is stored under the `kilo.goal` session metadata key, including any persisted wakeup or cron wait that lets a backend restart restore a waiting goal.
- Headless mode supports only status and controls through `kilo run --command goal`, which accepts no argument, `pause`, or `clear`. The agent can still start or resume a goal itself with the `goal` tool.

## Related

- [Using Agents](/docs/code-with-ai/agents/using-agents) for agent selection and tool access
- [Session History and Search](/docs/code-with-ai/agents/session-history) for resuming and forking sessions
- [CLI](/docs/code-with-ai/platforms/cli) for the full slash-command list
