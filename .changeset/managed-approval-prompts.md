---
"kilo-code": patch
"@kilocode/cli": patch
---

Respect organization policy in VS Code: keep managed approvals one-time and actionable after reconnect, respect restrictions on local provider credentials, and hide session dollar amounts when visibility is restricted or cannot be verified. Block all client PostHog uploads when the active organization disables telemetry, without changing usage accounting.

Refresh the active organization policy with `/reload` without restarting the editor.

Select which organization's policy to apply from VS Code without changing the account used for inference, billing, or hosted history.
