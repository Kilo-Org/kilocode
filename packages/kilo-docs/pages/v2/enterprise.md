---
title: "Kilo v2 for Enterprise"
description: "One-page enterprise deployment guide for Kilo v2: managed policies, MDM, provider and MCP restrictions, OS sandboxing, and Kilo Cloud governance."
noindex: true
---

# Enterprise

Kilo v2 gives security and platform teams two complementary control planes:

1. **Machine-level managed configuration and policies:** Deployed to developer workstations via OS system paths or MDM. Enforced locally before any user or repository config loads.
2. **Kilo Cloud Enterprise governance:** Centralized [SSO](/docs/collaborate/enterprise/sso), [Sub-organizations](/docs/collaborate/enterprise/sub-organizations), [Groups](/docs/collaborate/enterprise/groups), [Model Access Controls](/docs/collaborate/enterprise/model-access-controls), and [Audit Logs](/docs/collaborate/enterprise/audit-logs).

## Managed configuration locations

Place managed `kilo.json` (or `kilo.jsonc`) in the system directory for each platform:

| Platform | System configuration file |
|---|---|
| macOS | `/Library/Application Support/kilo/kilo.json` |
| Linux | `/etc/kilo/kilo.json` |
| Windows | `C:\ProgramData\kilo\kilo.json` |

On macOS, Kilo v2 also reads MDM managed preferences from `/Library/Managed Preferences/[<user>/]ai.opencode.managed.plist`.

{% callout type="warning" title="Lock down C:\\ProgramData\\kilo on Windows" %}
By default on Windows, standard users can create files under `C:\ProgramData`. Before copying your managed config, recreate the folder from an elevated Command Prompt so only `SYSTEM` and `Administrators` can write to it:

```cmd
rmdir /S /Q "C:\ProgramData\kilo" & mkdir "C:\ProgramData\kilo" ^
  && icacls "C:\ProgramData\kilo" /setowner "*S-1-5-32-544" /Q ^
  && icacls "C:\ProgramData\kilo" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)(F)" /grant:r "*S-1-5-32-544:(OI)(CI)(F)" /grant:r "*S-1-5-32-545:(OI)(CI)(RX)" /Q
```
{% /callout %}

Do not use `{env:...}` or `{file:~/...}` substitutions in managed config files, because users control their own environment and home directory.

## Policies vs. permissions

In Kilo v2, **`policies`** and **`permissions`** serve different roles:

- **`permissions`** control per-agent prompts (`allow`, `ask`, `deny`) where the nearest config wins.
- **`policies`** are a binary firewall (`allow` or `deny` only, never prompts) where **broader authority wins**. Statements in managed configuration and organization policy are evaluated after user and repository files, so a user or git repo can never lift an admin `deny`.

`policies` replaces v1's `enabled_providers` and `disabled_providers` lists (v1 files still load and normalize automatically).

### Policy evaluation order

Within one file, the **last matching statement wins** (put broad `deny` rules first, then specific `allow` exceptions). Across sources, higher authority always overrides lower authority:

1. macOS MDM managed preferences (highest)
2. System `kilo.json(c)` (`/Library/Application Support/kilo`, `/etc/kilo`, `%ProgramData%\kilo`)
3. Connected Kilo organization policy
4. Global `~/.config/kilo/kilo.json(c)`
5. Project `kilo.json(c)` and `.kilo/kilo.json(c)` (lowest)

### Policy actions

| Action | Resource format | Controls |
|---|---|---|
| `provider.use` | Provider ID (for example `kilo`, `anthropic`, `openai`, custom ID) | Which model providers appear in the catalog and can be used. |
| `tool.use` | `<action>:<pattern>` (for example `shell:git push *`, `read:*/.ssh/*`) | Hard-denies tool calls, overriding agent rules and saved approvals. |
| `mcp.use` | Configured MCP server name | Which MCP servers can load. |
| `skill.use` | Skill ID | Which skills can load. |
| `plugin.use` | Unversioned npm package name, git URL, or absolute path | Which plugins can load. |
| `integration.connect` | Integration ID | Which integrations `/connect` lists and allows connecting. |
| `integration.use` | `<integration>` or `<integration>#<account>` | What a connected integration can supply (providers, models, web search, MCP servers). |
| `websearch.use` | Web search provider ID | Which web search backends the `websearch` tool can use. |
| `experimental.server.pair` | `*` | Blocks remote pairing links, paired devices, and remote tunnels. |

## Ready-to-deploy policy templates

### 1. Allow only an approved internal gateway

Deny all providers, then allow only your approved provider:

```jsonc
{
  "providers": {
    "company-ai": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "https://ai.company.example/v1"
      }
    }
  },
  "policies": [
    { "action": "provider.use", "resource": "*", "effect": "deny" },
    { "action": "provider.use", "resource": "company-ai", "effect": "allow" }
  ]
}
```

### 2. Restrict MCP servers, dangerous tools, and plugins

```jsonc
{
  "policies": [
    { "action": "mcp.use", "resource": "*", "effect": "deny" },
    { "action": "mcp.use", "resource": "github", "effect": "allow" },
    { "action": "plugin.use", "resource": "*", "effect": "deny" },
    { "action": "tool.use", "resource": "shell:git push *", "effect": "deny" },
    { "action": "tool.use", "resource": "read:*/.ssh/*", "effect": "deny" },
    { "action": "tool.use", "resource": "edit:*.env", "effect": "deny" }
  ]
}
```

### 3. Disable remote access and require approval for shell commands

```jsonc
{
  "policies": [
    { "action": "experimental.server.pair", "resource": "*", "effect": "deny" },
    { "action": "experimental.permission.save", "resource": "*", "effect": "deny" },
    { "action": "experimental.tool.auto", "resource": "shell:*", "effect": "deny" }
  ]
}
```

- `experimental.server.pair` blocks remote pairing and non-loopback connections from startup. Run `kilo service restart` after deploying to close any active tunnel.
- `experimental.permission.save` disables "Allow always" and ignores previously saved approvals.
- `experimental.tool.auto` forces a human prompt for every shell command, even when an agent rule allows it.

## Additional Kilo security and privacy controls

Combine `policies` with Kilo's built-in workstation and cloud guardrails:

- **OS Sandboxing (`sandbox`):** Confines filesystem writes to the workspace and blocks outbound network traffic by default on macOS and Linux. Enable globally in managed config; project configs can only tighten sandbox rules, never disable them or add `allowed_hosts`/`writable_paths`. See [Sandboxing](/docs/getting-started/settings/sandboxing).
- **Zero-training model filter (`hide_prompt_training_models: true`):** Hides Kilo Gateway models that may train on prompts and denies provider data collection.
- **Auto-approve guardrail (`auto_approve: false`):** Project configs can turn auto-approve off, never on. Explicit policy denies always take precedence.
- **Privacy mode (`privacy_mode: true`):** Blurs account email, balance, and team name in the TUI.
- **Kilo Cloud Enterprise controls:** Manage organization-wide [SSO](/docs/collaborate/enterprise/sso), [Sub-organizations](/docs/collaborate/enterprise/sub-organizations), [Groups](/docs/collaborate/enterprise/groups), [Model Access Controls](/docs/collaborate/enterprise/model-access-controls), and [Audit Logs](/docs/collaborate/enterprise/audit-logs).

## Verify your deployment

1. Run `kilo debug config` as a standard user and verify the managed file path and `policies` appear in the loaded sources.
2. Open `/connect` and `/models` and confirm only approved providers and models are visible.
3. Trigger a denied tool call and verify it fails with `Blocked by configuration policy` without prompting.
4. Check the server log for policy validation warnings (invalid statements are dropped with a warning while remaining statements continue to apply).
