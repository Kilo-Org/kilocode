---
"@kilocode/cli": patch
---

Ask mode no longer auto-approves git commands that write a file or run a program through an option (`git log --output`, `git ls-remote --upload-pack`) or that put a writing subcommand after an allowed prefix (`git remote -v add`, `git branch -r -d`).
