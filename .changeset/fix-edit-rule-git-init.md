---
"@kilocode/cli": patch
---

Fix `edit` permission rules not applying in folders that are not Git repositories. Rules now match consistently before and after `git init`.
