---
"@kilocode/cli": patch
---

Fix aborted tool calls leaving zombie fibers behind: aborting a message while a tool waited for a permission answer now interrupts the tool, clearing the orphaned permission request and releasing the edit tool's per-file lock so the file stays editable in other sessions.
