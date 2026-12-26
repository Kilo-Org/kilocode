---
"@kilocode/cli": patch
---

Apply the repository root `.kilocodeignore` when a session starts in a subfolder of the repository. Inside a git repository only the root file is read now; a `.kilocodeignore` placed in the subfolder itself is no longer loaded, so move its rules to the root file.
