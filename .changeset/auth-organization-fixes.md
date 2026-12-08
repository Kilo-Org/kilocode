---
"@kilocode/cli": patch
---


Fix organization selection after managed sign-in in the TUI and JetBrains, allow returning to the personal account with `kilo account select-organization personal`, report the selected organization in auth status, refresh account status against the issuer so revoked sign-ins are detected, and restore non-Kilo provider usage in managed mode.
