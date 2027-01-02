---
"@kilocode/cli": patch
"@kilocode/sdk": patch
---

Include turn identity and requested model selection in synced session closes, preserving continuation IDs and distinct turns across retries. Any attribution value the server would reject is left out on its own, and the close is always kept.
