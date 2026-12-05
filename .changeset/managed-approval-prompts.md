---
"kilo-code": patch
"@kilocode/cli": patch
---

Respect organization policy in VS Code: keep managed approvals one-time and actionable after reconnect, respect restrictions on local provider credentials, and hide session dollar amounts when visibility is restricted or cannot be verified. Block all client PostHog uploads when the active organization disables telemetry, without changing usage accounting.

Refresh the active organization policy with `/reload` without restarting the editor.

Select an organization's policy from VS Code and use that organization's authorized Gateway models and billing. Hosted history is unchanged.

Hide models that use client-supplied credentials and local provider connection options when the organization disables client BYOK.

Prompt VS Code users with a legacy Kilo login to sign in again using the new account flow instead of blocking sign-in.

Explain when Kilo refuses to authorize an organization switch instead of reporting it as browser consent denial.
