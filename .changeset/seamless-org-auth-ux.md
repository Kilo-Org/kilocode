---
"@kilocode/cli": patch
"kilo-code": patch
---

Improve Kilo account sign-in and organization switching across CLI, TUI, and VS Code: support device-code challenges and browser reopen/cancel controls during organization switches, allow locked/organization-only SSO accounts to sign in from VS Code and TUI and then authorize their organization cleanly, fall back automatically to device login when a browser cannot open, display active managed Kilo accounts in `kilo auth list`, and document `kilo account` in `kilo --help`.
