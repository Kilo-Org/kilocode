---
"@kilocode/cli": patch
---

Stop retrying remote registration (and warning every heartbeat) for sessions created before signing in to a Kilo account; they now stay local-only for the current remote connection.
