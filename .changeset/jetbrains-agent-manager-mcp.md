---
"@kilocode/kilo-jetbrains": minor
---

Expose the Agent Manager MCP server by default in JetBrains **Integrations** settings: agents can create worktrees and cloud workspaces with starting prompts, read PR status as shown in the UI, and list or run workflows in sessions. Kilo core automatically registers the server for open projects and sessions, and the Integrations toggle stops the local server and unregisters it when turned off.
