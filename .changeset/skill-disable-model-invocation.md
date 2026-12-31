---
"@kilocode/cli": patch
---

Honor the `disable-model-invocation` frontmatter field in skills. Skills set to `true` are no longer offered to the model for automatic invocation, but remain available through their slash command.
