---
"@kilocode/cli": patch
---

Keep prompt caching intact across midnight by removing the current date from the system prompt environment block; each message already carries a fresh timestamp.
