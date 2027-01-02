---
"@kilocode/cli": patch
---

Stop Ask mode from auto-approving git read commands that can write files or run programs. Flags such as `git log/show/diff --output`, `git ls-remote --upload-pack`/`--exec`, `git remote` write subcommands, and `git branch` delete/move/copy/upstream flags are now denied, while ordinary read-only git commands stay allowed.
