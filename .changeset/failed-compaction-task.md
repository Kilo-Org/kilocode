---
"@kilocode/cli": patch
---

Stop retrying a failed compaction on every later prompt, so switching models after a provider error (such as running out of credits) lets the session continue instead of staying stuck on the old model.
