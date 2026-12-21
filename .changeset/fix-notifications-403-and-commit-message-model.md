---
"@kilocode/cli": patch
"kilo-code": patch
---

Silence expected 403 `not_available_in_this_mode` responses from `/kilo/notifications` in VS Code, forward the active VS Code model to `/commit-message`, and include the resolved `providerID/modelID` in commit-message generation errors.
