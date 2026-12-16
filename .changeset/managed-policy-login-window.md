---
"@kilocode/cli": patch
---

Keep accounts in a required organization blocked when its permission policy cannot be verified or enforced instead of falling back to personal access, and allow local personal sessions with `KILO_ORGANIZATION_ID=personal` when no account is signed in.
