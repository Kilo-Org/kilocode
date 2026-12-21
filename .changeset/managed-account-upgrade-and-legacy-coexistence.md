---
"@kilocode/cli": patch
"kilo-code": patch
---

Restore cached required-organization grants on upgraded v7.9.0 accounts without re-login, promote required window organization switches to the shared account record, and stop background account refreshes from wiping legacy `auth.json` credentials used by co-running pre-7.9 editor windows.
