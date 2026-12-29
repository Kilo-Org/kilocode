---
"@kilocode/cli": patch
---

Return shell commands on Windows when the shell exits, instead of waiting for a background descendant holding stdout/stderr and then reporting a termination that never happened.
