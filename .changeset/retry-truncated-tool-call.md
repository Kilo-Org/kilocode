---
"@kilocode/cli": patch
---

Retry a response that opens a tool call and then ends with `stop` or an unexpected `other` finish before the call's arguments arrive. Previously the half-opened call settled as an aborted tool and the turn ended as if the model had finished, so the requested work never ran and the user saw only "Tool execution aborted". The retry uses the existing bounded incomplete-response budget, so a provider that keeps truncating still stops with a visible error. The discard only fires when no visible text reached the user, and a retried attempt still reports the cost and tokens the provider already billed for the step it abandoned.
