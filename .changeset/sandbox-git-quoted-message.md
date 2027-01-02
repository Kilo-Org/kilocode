---
"@kilocode/cli": patch
---

Request sandbox approval for a standalone `git commit` whose quoted `-m` message contains a semicolon or other shell metacharacters, instead of running it inside the sandbox and failing on the index lock.
