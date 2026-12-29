---
title: "Sessions & Sharing"
description: "Share and collaborate on Kilo Code sessions"
---

# Sessions & Sharing

A session is your platform-agnostic interaction with Kilo. It remembers your repository, your task, and the conversation so you can pause and resume work without losing context. Local session history and metadata stay in a local SQLite database on the machine where Kilo runs, though organization local v2 sessions can sync to Kilo Cloud. Account-backed cloud sessions are private to your account by default. You can optionally share a session link with others who can read or fork it.

## What a session keeps for you

- Repository you chose to work on
- The conversation with the agent (your prompts and the agent’s replies)
- Task metadata (what the agent is doing for you)
- Optional Git context (for example, the repo URL and a lightweight snapshot of state) so the agent can pick up where it left off

This information lets Kilo show your recent sessions and continue right from the same context the next time you open it.

## Quick start: Create a session

1. Choose the repository. Pick the GitHub repository you want the agent to work with.
2. Describe the task. (e.g., “Add dark mode toggle and unit tests”).
3. Interact with Kilo via any of our interfaces- the CLI, the Cloud Agent, or the Extensions in your favorite IDE.

## Continue where you left off

1. Open **Cloud** → **Sessions** in the web sidebar, or open the **Agents** tab on mobile, and select the session you want to resume.
2. The chat will load with your previous messages and context so the agent can keep going without re-explaining your task.

### Resume on another device

Web and mobile session screens track the session and the message on screen, so you can pick the same session up somewhere else. On the web, use the **Copy link** action in the session header. On mobile, open the **Context usage** sheet from the session header and use **Copy link** there. Then open that link on another device to land on the same message.

- A link that points at an older message loads older history, up to a bounded number of pages, to reach it.
- A link whose recorded message can no longer be reached opens at the end of the transcript.
- A link to a session your signed-in account cannot see shows **Not found** or **Access denied** with a **Back to sessions** action.
- If you open the link while signed out, the recorded position is kept through sign-in.
- After you send a message or command from a resumed position, the transcript follows the new output.

## Share a session (read‑only)

You can share a session with anyone via a link. A shared page:

1. Shows the full read-only conversation transcript, along with the sharer, session title, repository, branch, and creation date
2. Rewrites private Cloud Agent workspace paths to a public workspace path in the shared copy
3. Provides safe “open in editor” or CLI actions so collaborators can try your session themselves
4. Lives at a URL like `/s/SHARE_TOKEN` and is visible to anyone with the link

When you create a link, choose how long it lasts: **1 hour**, **1 day**, **7 days**, **30 days**, or **Never expires**. New links default to 7 days.

You also choose whether the link **includes new messages**:

- With **Include new messages** off (the default), the link shows a snapshot of the conversation from when you created it.
- With **Include new messages** on, the link follows the conversation as it continues, for as long as the link lasts.

The same lifetime and new-message options apply when you share a cloud session from the web and when you share an authenticated session through MCP. Creating a replacement link disables the previous link for that session. Reopening the share dialog does not show the previous link URL; it only offers to create a replacement link, which disables the previous link for that session.

Unsharing a session disables its link. Links created before these options were available keep their original lifetime and message behavior; create a new link if you need a different duration or live updates.

Note: Sharing creates a read‑only view for the public link so your private session remains in your account.

## Fork a shared session (make it yours)

If someone shares a session with you, you can fork it to create your own copy:

- From the share page, choose “Open in Editor” (recommended).
- From the CLI, import the share link to get a local copy: `kilo import https://app.kilo.ai/s/SHARE_TOKEN`
- In the CLI TUI, open a session and run `/fork` to fork it from a chosen message.

Forking creates a new session with its own ID and copies over the relevant context so you can continue independently.

## Where your session data lives

Kilo stores local session history and metadata in an SQLite database on the machine where Kilo runs. For organization accounts, local v2 sessions can also sync to Kilo Cloud. Local session sync is enabled by default; an organization owner or admin can turn it off with **Local session sync** in organization settings. Turning it off stops new uploads for the organization but does not delete sessions that were already synced to Kilo Cloud, and hosted Cloud Agent sessions are unaffected. Each child organization manages its own local session sync setting.

Cloud sessions and shared-session copies use Kilo's cloud services and are separate from the local database. If you share a session, Kilo keeps the shared copy for the link's lifetime while the original session remains private.

See [Session History and Search](/docs/code-with-ai/agents/session-history) to find the local database, search session titles or transcripts, and inspect sessions with the CLI or SQLite.

Good practice:

1. Don’t paste secrets into prompts. Use environment variables when needed.
2. If a share link is created, treat it like any other public link—anyone with it can view the shared copy.

## Power‑user tips

1. Keep your task description focused; you can refine it with follow‑up prompts.
2. Use setup commands to prepare the environment the agent runs in (e.g., install dependencies).
3. For collaboration, share and ask teammates to fork; you’ll each have independent progress and costs.
